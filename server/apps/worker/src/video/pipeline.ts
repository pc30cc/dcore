import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { FACE_CHECK_MAX_MS, FACE_CHECK_MAX_SIDE, FACE_CHECK_MIN_MS } from '@app/shared';
import { FACE_CHECK_CLIP_MAX_BYTES, PROFILE_VIDEO_SERVED_MAX_BYTES } from '@app/shared/server';
import sharp from 'sharp';
import { z } from 'zod';
import { blurhashOf, WEBP_QUALITY } from '../photos/image.js';
import { runTool, ToolFailedError } from './tools.js';

/**
 * From an uploaded clip to what is served: ffprobe checks it is a video this
 * pipeline takes, ffmpeg re-encodes it upright (H.264 High, yuv420p, AAC)
 * within 720 x 1280 and 30 fps, cut to the switch's length and to the end of
 * the picture, with no metadata of the source (no location, creation time,
 * rotation or chapters), and the output is probed again before anything is
 * written. Then a poster frame and three frames for moderation, all 640 px
 * WebP. Every length is the video stream's own: an audio track may run
 * longer than the picture, and the file's length is the longest stream's.
 *
 * A face check's clip ({@link prepareFaceClip}) goes the same way within its
 * own bounds, without its sound and without frames: a person looks at it.
 *
 * Every tool reads only files (`-protocol_whitelist file`, demuxer `mov`
 * forced) inside the job's own temporary directory, opens only the decoders
 * of {@link VIDEO_DECODERS}, refuses pictures over {@link VIDEO_MAX_PIXELS}
 * and decodes and encodes on {@link TOOL_THREADS} threads.
 *
 * A file the pipeline cannot take, or whose output fails a check (streams,
 * size, length, poster, frames), is an UnreadableVideoError (the row is
 * rejected `unreadable`, not retried); any other error is a tool that does
 * not start.
 */

export const VIDEO_CODECS: ReadonlySet<string> = new Set(['h264', 'hevc', 'mpeg4', 'vp9', 'av1']);
export const VIDEO_MAX_SIDE = 4096;
export const VIDEO_MIN_SECONDS = 1;
/** The longest a source may run past the switch's length (it is cut to the length). */
export const VIDEO_SLACK_SECONDS = 1;
export const VIDEO_SHORT_SIDE = 720;
export const VIDEO_LONG_SIDE = 1280;
export const VIDEO_MAX_FPS = 30;
export const FRAME_WIDTH = 640;
/** Where the moderation frames are taken, as parts of the length. */
export const MODERATION_POINTS = [0.1, 0.5, 0.9] as const;
/** The poster's time: half a second in, or the middle of a shorter clip. */
export const POSTER_SECONDS = 0.5;
/**
 * The decoders a tool may open, by ffmpeg's decoder names (the list is
 * matched against the decoder, not the codec): the video codecs taken, with
 * libdav1d, the decoder ffmpeg picks for AV1, and the audio codecs taken,
 * with mp3float, the one it picks for MP3. A stream needing any other
 * decoder makes ffprobe fail, so its file is unreadable; a stream with no
 * decoder at all (a timecode or metadata track) is not opened.
 */
export const VIDEO_DECODERS = ['h264', 'hevc', 'mpeg4', 'vp9', 'av1', 'libdav1d', 'aac', 'mp3', 'mp3float', 'opus', 'amrnb', 'amrwb'].join(',');
/** The largest picture a decoder takes, 4096 x 4096. */
export const VIDEO_MAX_PIXELS = 16_777_216;
/** Threads of each decoder and of the encoder. */
export const TOOL_THREADS = 2;

/** Before `-f mov -i <file>` of every tool: files only, the decoders allowed, their picture and thread limits. */
const DECODE_ARGS: readonly string[] = [
  '-protocol_whitelist',
  'file',
  '-codec_whitelist',
  VIDEO_DECODERS,
  '-max_pixels',
  String(VIDEO_MAX_PIXELS),
  '-threads',
  String(TOOL_THREADS),
];

/** What the output's tags may hold: the container's brand tags, and per stream its language and handler. */
const FORMAT_TAGS: ReadonlySet<string> = new Set(['major_brand', 'minor_version', 'compatible_brands']);
const STREAM_TAGS: ReadonlySet<string> = new Set(['language', 'handler_name']);

export type UnreadableVideoReason = 'probe' | 'no_video' | 'codec' | 'duration' | 'too_large' | 'transcode' | 'output' | 'frame';

/** The upload is not a clip this pipeline takes (status 4, `unreadable`). */
export class UnreadableVideoError extends Error {
  readonly reason: UnreadableVideoReason;
  /** Which check failed, in the pipeline's own words (never text read from the file), for the log. */
  readonly detail: string | undefined;

  constructor(reason: UnreadableVideoReason, options: { cause?: unknown; detail?: string } = {}) {
    super(`video not usable: ${reason}${options.detail ? ` (${options.detail})` : ''}`, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'UnreadableVideoError';
    this.reason = reason;
    this.detail = options.detail;
  }
}

const tags = z.record(z.string(), z.unknown()).optional();
const probeSchema = z.object({
  format: z.object({ duration: z.string().optional(), tags }).optional(),
  streams: z
    .array(
      z.object({
        index: z.number().int(),
        codec_type: z.string().optional(),
        codec_name: z.string().optional(),
        width: z.number().int().optional(),
        height: z.number().int().optional(),
        duration: z.string().optional(),
        tags,
        side_data_list: z.array(z.record(z.string(), z.unknown())).optional(),
      }),
    )
    .default([]),
});
export type VideoProbe = z.infer<typeof probeSchema>;
type ProbedStream = VideoProbe['streams'][number];

function fileArg(path: string): string {
  return `file:${path}`;
}

/** ffprobe's view of a file as MP4/MOV; a file it cannot read as one (a stream with a decoder not allowed included) is unreadable. */
export async function probeVideo(path: string): Promise<VideoProbe> {
  let stdout: string;
  try {
    ({ stdout } = await runTool('ffprobe', ['-v', 'error', ...DECODE_ARGS, '-f', 'mov', '-print_format', 'json', '-show_format', '-show_streams', '-i', fileArg(path)]));
  } catch (error) {
    if (error instanceof ToolFailedError) throw new UnreadableVideoError('probe', { cause: error });
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch (error) {
    throw new UnreadableVideoError('probe', { cause: error });
  }
  const parsed = probeSchema.safeParse(json);
  if (!parsed.success) throw new UnreadableVideoError('probe', { cause: parsed.error });
  return parsed.data;
}

/** A stream's own length in seconds; null without a positive one. */
export function streamSeconds(stream: ProbedStream | undefined): number | null {
  if (stream?.duration === undefined) return null;
  const n = Number(stream.duration);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** What a source's picture may be. */
export interface SourceBounds {
  minSeconds: number;
  maxSeconds: number;
  /** Of the stored picture, either way. */
  maxSide: number;
}

export interface CheckedSource {
  /** The index of the video stream used (the first one in a codec taken). */
  videoIndex: number;
  /** That stream's own length. */
  durationSeconds: number;
}

/**
 * The source's checks: a video stream in a codec taken, its sides, and its
 * own length (not the file's, which a longer audio track sets).
 */
export function checkSource(probe: VideoProbe, bounds: SourceBounds): CheckedSource {
  const videos = probe.streams.filter((s) => s.codec_type === 'video');
  if (videos.length === 0) throw new UnreadableVideoError('no_video');
  const stream = videos.find((s) => s.codec_name !== undefined && VIDEO_CODECS.has(s.codec_name));
  if (!stream) throw new UnreadableVideoError('codec');
  if (!stream.width || !stream.height || stream.width > bounds.maxSide || stream.height > bounds.maxSide) throw new UnreadableVideoError('too_large');
  const duration = streamSeconds(stream);
  if (duration === null || duration < bounds.minSeconds || duration > bounds.maxSeconds) throw new UnreadableVideoError('duration');
  return { videoIndex: stream.index, durationSeconds: duration };
}

/** The scale factor ffmpeg evaluates on the upright picture: down only, short side ≤ 720, long side ≤ 1280. */
const SCALE = `min(1,min(${VIDEO_SHORT_SIDE}/min(iw,ih),${VIDEO_LONG_SIDE}/max(iw,ih)))`;
const SCALE_FILTER = `scale=w='max(2,trunc(iw*${SCALE}/2)*2)':h='max(2,trunc(ih*${SCALE}/2)*2)'`;

/** ffmpeg's arguments for the output, cut at `seconds`, with the source's first audio track unless `sound` is false (exported for the tests). */
export function transcodeArgs(input: string, output: string, videoIndex: number, seconds: number, sound = true): string[] {
  return [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    ...DECODE_ARGS,
    '-f',
    'mov',
    // Rotation is applied by ffmpeg's default autorotation. The flag is not passed: from 7.0 on it takes no value,
    // and `-autorotate 1` there reads the 1 as an output file. checkOutput refuses an output still rotated.
    '-i',
    fileArg(input),
    '-map',
    `0:${videoIndex}`,
    ...(sound ? ['-map', '0:a:0?'] : []),
    '-t',
    seconds.toFixed(3),
    '-vf',
    SCALE_FILTER,
    '-fpsmax',
    String(VIDEO_MAX_FPS),
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    // No closed captions carried over from the source's side data.
    '-a53cc',
    '0',
    '-threads',
    String(TOOL_THREADS),
    '-preset',
    'veryfast',
    '-profile:v',
    'high',
    '-crf',
    '26',
    '-maxrate',
    '2.5M',
    '-bufsize',
    '5M',
    ...(sound ? ['-c:a', 'aac', '-b:a', '96k'] : []),
    '-map_metadata',
    '-1',
    '-map_metadata:s',
    '-1',
    '-map_chapters',
    '-1',
    '-fflags',
    '+bitexact',
    '-flags:v',
    '+bitexact',
    ...(sound ? ['-flags:a', '+bitexact'] : []),
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    '-y',
    fileArg(output),
  ];
}

function rotationOf(stream: ProbedStream): number {
  const fromTag = Number(stream.tags?.['rotate'] ?? 0);
  const fromMatrix = stream.side_data_list?.find((d) => d['side_data_type'] === 'Display Matrix')?.['rotation'];
  return (typeof fromMatrix === 'number' ? fromMatrix : 0) || (Number.isFinite(fromTag) ? fromTag : 0);
}

/** An output check that failed: the file is not served (the row is rejected `unreadable`). */
function badOutput(detail: string): UnreadableVideoError {
  return new UnreadableVideoError('output', { detail });
}

/**
 * The output's checks: one H.264 video stream within the bounds and with a
 * length of its own, at most one AAC audio stream, no rotation, and no tag
 * beyond the brand tags and each stream's language and handler. The muxer's
 * zero vendor field and the encoder's own name (`Lavc libx264`, no version
 * with the bitexact flags) are read back as tags too and are the pipeline's,
 * not the source's. `durationSeconds` is the video stream's length.
 */
export function checkOutput(probe: VideoProbe): { width: number; height: number; durationSeconds: number } {
  const videos = probe.streams.filter((s) => s.codec_type === 'video');
  const audios = probe.streams.filter((s) => s.codec_type === 'audio');
  const video = videos[0];
  if (!video || videos.length !== 1 || video.codec_name !== 'h264' || audios.length > 1 || probe.streams.length !== videos.length + audios.length) {
    throw badOutput('unexpected streams');
  }
  if (audios[0] && audios[0].codec_name !== 'aac') throw badOutput('unexpected audio codec');
  const { width, height } = video;
  if (!width || !height || Math.min(width, height) > VIDEO_SHORT_SIDE || Math.max(width, height) > VIDEO_LONG_SIDE || width % 2 !== 0 || height % 2 !== 0) {
    throw badOutput('unexpected size');
  }
  if (rotationOf(video) !== 0 || video.side_data_list?.some((d) => d['side_data_type'] === 'Display Matrix')) throw badOutput('rotation left');
  for (const key of Object.keys(probe.format?.tags ?? {})) if (!FORMAT_TAGS.has(key)) throw badOutput(`format tag ${key} left`);
  for (const stream of probe.streams) {
    for (const [key, value] of Object.entries(stream.tags ?? {})) {
      if (STREAM_TAGS.has(key)) continue;
      if (key === 'vendor_id' && value === '[0][0][0][0]') continue;
      if (key === 'encoder' && stream === video && value === 'Lavc libx264') continue;
      throw badOutput(`stream tag ${key} left`);
    }
  }
  const durationSeconds = streamSeconds(video);
  if (durationSeconds === null) throw badOutput('no video length');
  return { width, height, durationSeconds };
}

/** The output read back by ffprobe; one it cannot read is not served. */
async function probeOutput(path: string): Promise<VideoProbe> {
  try {
    return await probeVideo(path);
  } catch (error) {
    if (error instanceof UnreadableVideoError) throw new UnreadableVideoError('output', { cause: error, detail: 'not readable' });
    throw error;
  }
}

interface EncodedClip {
  /** The output's path in the temporary directory. */
  output: string;
  bytes: number;
  width: number;
  height: number;
  durationSeconds: number;
}

/** Encodes one video stream of `input` into `dir` (see {@link transcodeArgs}); an output that fails a check or is over `maxBytes` is not used. */
async function encodeClip(dir: string, input: string, videoIndex: number, seconds: number, options: { sound: boolean; maxBytes: number }): Promise<EncodedClip> {
  const output = join(dir, 'out.mp4');
  try {
    await runTool('ffmpeg', transcodeArgs(input, output, videoIndex, seconds, options.sound));
  } catch (error) {
    // A clip that probes but does not decode, or one so heavy it does not finish within the limit (ToolTimeoutError).
    if (error instanceof ToolFailedError) throw new UnreadableVideoError('transcode', { cause: error });
    throw error;
  }
  const probe = await probeOutput(output);
  const checked = checkOutput(probe);
  if (!options.sound && probe.streams.length > 1) throw badOutput('sound left');
  const { size } = await stat(output);
  if (size > options.maxBytes) throw badOutput(`${size} bytes, over ${options.maxBytes}`);
  return { output, bytes: size, ...checked };
}

/**
 * One frame of `input` at `atSeconds` as PNG bytes, read back from the
 * temporary directory. No frame there (ffmpeg exits 0 without writing one
 * past the last picture), a failed run or a PNG that does not decode is
 * unreadable.
 */
async function frameAt(dir: string, input: string, atSeconds: number, name: string): Promise<Buffer> {
  const out = join(dir, `${name}.png`);
  try {
    await runTool('ffmpeg', [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      ...DECODE_ARGS,
      '-ss',
      atSeconds.toFixed(3),
      '-f',
      'mov',
      '-i',
      fileArg(input),
      '-map',
      '0:v:0',
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2',
      '-y',
      fileArg(out),
    ]);
  } catch (error) {
    if (error instanceof ToolFailedError) throw new UnreadableVideoError('frame', { cause: error, detail: name });
    throw error;
  }
  const written = await stat(out).catch(() => null);
  if (!written?.isFile() || written.size === 0) throw new UnreadableVideoError('frame', { detail: `${name}: none at ${atSeconds.toFixed(3)} s` });
  try {
    return await sharp(out).png().toBuffer();
  } catch (error) {
    throw new UnreadableVideoError('frame', { cause: error, detail: name });
  }
}

export interface WebpFrame {
  body: Buffer;
  width: number;
  height: number;
}

async function webpOf(png: Buffer): Promise<WebpFrame> {
  const { data, info } = await sharp(png).resize({ width: FRAME_WIDTH, withoutEnlargement: true }).webp({ quality: WEBP_QUALITY, effort: 4 }).toBuffer({ resolveWithObject: true });
  return { body: data, width: info.width, height: info.height };
}

export interface ProcessedVideo {
  /** The served file's path in the temporary directory. */
  output: string;
  bytes: number;
  width: number;
  height: number;
  /** The served video stream's length. */
  durationMs: number;
  poster: WebpFrame;
  blurhash: string;
  /** At 10 %, 50 % and 90 % of the video stream's length. */
  frames: WebpFrame[];
}

/**
 * Probes, re-encodes and frames the upload at `input` (inside `dir`).
 * Throws UnreadableVideoError for a file this pipeline does not take or
 * whose output is not as it must be (checks, size, poster and frames); any
 * other error (a tool that does not start) is the job's, which retries.
 */
export async function processVideo(dir: string, input: string, maxSeconds: number): Promise<ProcessedVideo> {
  // Of 1 s up to the switch's length plus the slack.
  const source = checkSource(await probeVideo(input), { minSeconds: VIDEO_MIN_SECONDS, maxSeconds: maxSeconds + VIDEO_SLACK_SECONDS, maxSide: VIDEO_MAX_SIDE });
  // Cut at the end of the picture too: audio past it is not served.
  const { output, bytes, ...out } = await encodeClip(dir, input, source.videoIndex, Math.min(maxSeconds, source.durationSeconds), {
    sound: true,
    maxBytes: PROFILE_VIDEO_SERVED_MAX_BYTES,
  });
  const posterPng = await frameAt(dir, output, Math.min(POSTER_SECONDS, out.durationSeconds / 2), 'poster');
  const poster = await webpOf(posterPng);
  const blurhash = await blurhashOf(() => sharp(posterPng), out.width, out.height);
  const frames: WebpFrame[] = [];
  for (const [i, point] of MODERATION_POINTS.entries()) {
    frames.push(await webpOf(await frameAt(dir, output, out.durationSeconds * point, `frame-${i}`)));
  }
  return { output, bytes, width: out.width, height: out.height, durationMs: Math.round(out.durationSeconds * 1000), poster, blurhash, frames };
}

export interface FaceClip {
  /** The prepared clip's path in the temporary directory. */
  output: string;
  /** Its picture's length. */
  durationMs: number;
}

/**
 * Probes a face check's clip at `input` (inside `dir`) and encodes it again
 * for the team: 4 to 15 seconds of picture, at most 1280 on either side,
 * upright, without sound or metadata. It is encoded a little past the length
 * its header names, so a picture that runs on after it shows; such a file,
 * like every other this pipeline does not take, is an UnreadableVideoError.
 */
export async function prepareFaceClip(dir: string, input: string): Promise<FaceClip> {
  const source = checkSource(await probeVideo(input), { minSeconds: FACE_CHECK_MIN_MS / 1000, maxSeconds: FACE_CHECK_MAX_MS / 1000, maxSide: FACE_CHECK_MAX_SIDE });
  const { output, durationSeconds } = await encodeClip(dir, input, source.videoIndex, source.durationSeconds + 2 * VIDEO_SLACK_SECONDS, {
    sound: false,
    maxBytes: FACE_CHECK_CLIP_MAX_BYTES,
  });
  if (Math.abs(durationSeconds - source.durationSeconds) > VIDEO_SLACK_SECONDS) throw new UnreadableVideoError('duration', { detail: 'not the length its header names' });
  return { output, durationMs: Math.round(durationSeconds * 1000) };
}
