package app.core.feature.profile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.call.callDuration
import app.core.feature.card.DetailsNotice
import app.core.feature.card.DetailsSource
import app.core.feature.card.ProfileDetailsDialog
import app.core.feature.card.ProfileIcons
import app.core.feature.card.fieldIcon
import app.core.feature.card.of
import app.core.feature.card.rememberMiddle
import app.core.feature.card.spotifyKindText
import app.core.feature.hints.OwnQuestionModel
import app.core.feature.hints.OwnQuestionPart
import app.core.feature.hints.OwnQuestionSheet
import app.core.feature.onboarding.PhotoGuide
import app.core.feature.onboarding.PhotoPicking
import app.core.feature.onboarding.PhotoTile
import app.core.feature.onboarding.PhotosState
import app.core.feature.onboarding.photosErrorText
import app.core.feature.onboarding.stepErrorText
import app.core.feature.verify.FaceCard
import app.core.feature.verify.FaceCheckUi
import app.core.feature.verify.LocalFaceCheckWay
import app.core.feature.verify.rememberFaceCard
import app.core.feature.verify.rememberMainPhotoGuard
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.VideoClipMaker
import app.core.model.Catalog
import app.core.model.FieldDef
import app.core.model.OwnProfile
import app.core.model.OwnPrompt
import app.core.model.ProfileLinks
import app.core.model.ProfileLinksConfig
import app.core.model.ProfileVideoConfig
import app.core.model.RealtimeEvent
import app.core.model.TextState
import app.core.places.ReadPlacesAhead
import app.core.ui.components.AppBarTitle
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppSnackbar
import app.core.ui.components.EmptyState
import app.core.ui.components.HelperLine
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.PhotoOrigin
import app.core.ui.components.PushedAppBar
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.rememberPhotoOrigin
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.launch
import java.time.Instant

/** The sheet open over the editor (by what it edits), kept across a configuration change. */
internal sealed interface EditSheet : java.io.Serializable {
    /** Another question: the catalogue to pick from. */
    data object Pick : EditSheet

    /** Writing [promptId]'s answer, in place of the one at [position] (null: a new one). */
    data class Answer(val promptId: Int, val position: Int?) : EditSheet

    /** A different question in place of the one at [position]. */
    data class Change(val position: Int) : EditSheet

    /** Another question to answer in one's own voice: the catalogue's voice questions. */
    data object PickVoice : EditSheet

    /** Recording [promptId]'s answer, in place of the voice answer at [position] (null: a new one). */
    data class Voice(val promptId: Int, val position: Int?) : EditSheet

    data class Field(val fieldId: Int) : EditSheet

    /** The sensitive-fields consent, asked before [fieldId]'s first answer. */
    data class SensitiveAsk(val fieldId: Int) : EditSheet

    /** Withdrawing that consent, which deletes the sensitive answers. */
    data object SensitiveWithdraw : EditSheet

    /** A name of one's own, offered only after the team replaced one. */
    data object Name : EditSheet

    data object Job : EditSheet

    /** What they look for. */
    data object Goal : EditSheet

    /** Whom they want to meet. */
    data object Meets : EditSheet

    data object Instagram : EditSheet

    data object Spotify : EditSheet

    data object About : EditSheet

    /** The question they put to whoever writes to them. */
    data object Opening : EditSheet
}

/**
 * One's own page, to work on (m17), over the tabs. The app bar's end opens
 * it as others see it ([DetailsSource.Preview]), out of the main photo.
 * Under it how complete it is with the next step, the photos as they lead
 * the page ([PhotoMosaic]), what they look for and whom they want to meet,
 * then everything the page says, on cards that look as they do there and
 * show the answer itself: about me, the questions, their own question to
 * others, the short video, what is only told with leave, and the links.
 * Every card opens a sheet that saves it on its own; the bottom of the page
 * fades out under the edge.
 */
@Composable
fun EditProfileRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: EditProfileModel = viewModel(
        factory = viewModelFactory {
            initializer {
                EditProfileModel(
                    graph.api,
                    graph.ownPhotos,
                    graph.clock,
                    VoiceAnswers(graph.promptRecorder, graph.promptUploads),
                    graph.profileVideo,
                    onMeetsChanged = { graph.deck.filtersChanged() },
                ) { graph.config.config.value }
            }
        },
    )
    val opening: OwnQuestionModel = viewModel(factory = viewModelFactory { initializer { OwnQuestionModel(graph.api, graph.config.config) { graph.config.refresh() } } })
    val state by model.state.collectAsStateWithLifecycle()
    val question by opening.state.collectAsStateWithLifecycle()
    val config by graph.config.config.collectAsStateWithLifecycle()
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val said = remember { SnackbarHostState() }
    var sheet by rememberSaveable { mutableStateOf<EditSheet?>(null) }
    var preview by rememberSaveable { mutableStateOf(false) }
    val main = rememberPhotoOrigin()
    val origins = LocalPhotoOrigins.current
    val t = AppTheme.template
    val profile = state.profile
    val face = rememberFaceCard(profile, onStale = model::refresh)
    val catalog = config?.catalog ?: Catalog()
    // A moderation result for the account (a photo, the video, the question): read it again.
    LaunchedEffect(model, opening) {
        graph.realtime.events.filterIsInstance<RealtimeEvent.ProfileModerated>().collect {
            model.refresh()
            if (it.profile.opener != null) opening.read()
        }
    }
    // Back in front (from another app, or the screen turned on): what is still being made ready is read again.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        model.resumed()
        opening.resumed()
    }
    // A refusal that cannot be retried was said once; leaving the editor clears it.
    DisposableEffect(model) {
        onDispose {
            val step = graph.profileVideo.state.value.step
            if (step is VideoStep.Failed && !step.canRetry) graph.profileVideo.dismiss()
        }
    }
    val look = {
        origins.leaveFrom(main)
        preview = true
    }

    Box(Modifier.fillMaxSize().background(t.colors.bg)) {
        Column(Modifier.fillMaxSize()) {
            EditorBar(onBack, onPreview = look.takeIf { profile != null })
            when {
                profile != null -> EditorBody(
                    model,
                    profile,
                    catalog,
                    videoConfig = config?.profileVideo ?: ProfileVideoConfig(),
                    configV = config?.v ?: 0L,
                    clips = graph.videoClips,
                    playVideo = !preview && sheet == null,
                    main = main,
                    face = face,
                    now = graph.clock.now(),
                    opening = { OwnQuestionPart(question, profile.name, onOpen = { sheet = EditSheet.Opening }, onRetry = opening::read) },
                    onOpen = { sheet = it },
                )
                state.loading -> EditorSkeleton()
                else -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    EmptyState(
                        title = stepErrorText(state.loadError) ?: brandString(R.string.error_generic),
                        action = brandString(R.string.action_try_again),
                        onAction = model::load,
                    )
                }
            }
        }
        SnackbarHost(said, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(horizontal = Space.gutter, vertical = Space.lg)) { data -> AppSnackbar(data.visuals.message) }
    }

    if (profile != null) {
        EditSheets(
            sheet,
            model,
            profile,
            catalog,
            saving = state.saving,
            opening = { close ->
                OwnQuestionSheet(opening, onDismiss = close) { done ->
                    opening.heard()
                    done.words?.let { scope.launch { said.showSnackbar(resources.brandString(it)) } }
                }
            },
            onSheet = { sheet = it },
        )
        if (preview) {
            val card = remember(profile, catalog) { profile.asSeenByOthers(catalog, graph.photoCache::link) }
            ProfileDetailsDialog(
                card = card,
                catalog = catalog,
                source = DetailsSource.Preview,
                onDismiss = { preview = false },
                onPass = {},
                onLike = {},
                onSuperlike = null,
                onLikeItem = {},
                middle = rememberMiddle(ownsMessages = false),
                notice = profile.photos.photoWait()?.let { DetailsNotice(0, brandString(it.line())) },
            )
        }
    }
}

/** «ویرایش پروفایل», and at its end the page as others see it: in words, or as an eye where the title needs the room. */
@Composable
internal fun EditorBar(onBack: () -> Unit, onPreview: (() -> Unit)?) {
    val preview = brandString(R.string.me_preview)
    val words = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp().value / fontScale } >= EditLayout.BAR_WORDS
    PushedAppBar(
        onBack,
        actions = {
            when {
                onPreview == null -> Unit
                words -> TextAction(preview, onPreview)
                else -> AppIconButton(AppIcons.Eye, preview, onPreview)
            }
        },
    ) { AppBarTitle(brandString(R.string.me_edit)) }
}

/**
 * Whether the editor shows its questions: something answered, or a question
 * still to add. Nothing answered and nothing the catalogue offers puts no
 * heading over an empty group.
 */
internal fun promptsSectionShown(shown: Boolean, answered: Int, max: Int, left: Boolean, voiceLeft: Boolean): Boolean =
    shown || (answered < max && (left || voiceLeft))

@Composable
internal fun EditorBody(
    model: EditProfileModel,
    profile: OwnProfile,
    catalog: Catalog,
    videoConfig: ProfileVideoConfig = ProfileVideoConfig(),
    configV: Long = 0,
    clips: VideoClipMaker? = null,
    playVideo: Boolean = true,
    /** The main photo's place, for the page that opens out of it. */
    main: PhotoOrigin? = null,
    /** How the face check stands [now]; null while it is off. */
    face: FaceCheckUi? = null,
    now: Instant = Instant.now(),
    /** Their own question to others, after the questions they answer. */
    opening: @Composable () -> Unit = {},
    onOpen: (EditSheet) -> Unit,
) {
    val state by model.state.collectAsStateWithLifecycle()
    val photos by model.photos.state.collectAsStateWithLifecycle()
    var failedToOpen by remember { mutableStateOf(false) }
    val questions = questionsOf(model, catalog)
    if (model.fields().any { it.kind == "place" }) ReadPlacesAhead()
    val navigation = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    Box(Modifier.fillMaxSize()) {
        PhotoPicking(model.photos, onOpenFailed = { failedToOpen = it }, add = model::addPhoto) { pick ->
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(start = Space.gutter, end = Space.gutter, top = EditLayout.top, bottom = navigation + EditLayout.end),
            ) {
                val step = nextStep(profile, model.fields())
                CompletionCard(profile.completeness, step, onStep = stepAction(step, model, profile, questions, pick.takeIf { photos.free > 0 }, onOpen))
                profile.nameRejectReason?.takeIf { it.isNotBlank() }?.let { reason ->
                    Spacer(Modifier.height(EditorLayout.gap))
                    RenamedCard(profile.name, reason) { onOpen(EditSheet.Name) }
                }
                PhotosPart(photos, model, failedToOpen, main, face, pick)
                if (face != null) FaceCard(face, now, LocalFaceCheckWay.current, Modifier.padding(top = EditLayout.cardsTop))
                Spacer(Modifier.height(EditLayout.cardsTop))
                ChoiceCards(profile.intention, state.meets, catalog, onGoal = { onOpen(EditSheet.Goal) }, onMeets = { onOpen(EditSheet.Meets) })
                AboutPart(profile, model.fields(), onOpen)
                QuestionsPart(profile, questions, catalog, onOpen)
                opening()
                model.video?.let { work ->
                    val sending by work.state.collectAsStateWithLifecycle()
                    VideoSection(
                        video = profile.video,
                        config = videoConfig,
                        configV = configV,
                        work = sending,
                        clips = clips,
                        playInline = playVideo,
                        onAdd = work::add,
                        onRetry = work::retry,
                        onDiscard = work::dismiss,
                        onDelete = model::deleteVideo,
                    )
                }
                SensitivePart(profile, model.sensitiveFields(), allowed = state.sensitiveConsent == true, onOpen)
                LinksPart(profile.links ?: ProfileLinks(), model.links(), onOpen)
            }
        }
        PageFade(navigation + EditLayout.fade, Modifier.align(Alignment.BottomCenter))
    }
}

/** The page fades out under the phone's own bar. */
@Composable
private fun PageFade(height: Dp, modifier: Modifier) {
    val ground = AppTheme.template.colors.bg
    Box(modifier.fillMaxWidth().height(height).background(Brush.verticalGradient(0f to ground.copy(alpha = 0f), 0.8f to ground)))
}

/** What does the step that adds the most: the field, the photo or the question it stands for; null when there is nothing to open for it. */
private fun stepAction(step: NextStep?, model: EditProfileModel, profile: OwnProfile, questions: OwnQuestions, pick: (() -> Unit)?, onOpen: (EditSheet) -> Unit): (() -> Unit)? {
    val sheet = when (step?.kind) {
        null -> null
        NextStep.Kind.About -> EditSheet.About
        NextStep.Kind.Fields -> firstOpenField(profile, model.fields())?.let { EditSheet.Field(it.id) }
        NextStep.Kind.Intention -> EditSheet.Goal
        NextStep.Kind.Photo -> return pick
        // Its own card stands under the photos.
        NextStep.Kind.Face -> null
        NextStep.Kind.Prompt -> questions.next()
        NextStep.Kind.Job -> EditSheet.Job
    }
    return sheet?.let { { onOpen(it) } }
}

/** The first field with no answer yet, in the catalogue's order. */
internal fun firstOpenField(profile: OwnProfile, fields: List<FieldDef>): FieldDef? {
    val answered = profile.fields.map { it.fieldId }.toSet()
    return fields.firstOrNull { it.id !in answered }
}

/** The photos with their count, what is wrong with one, and the line that says what a good one is. */
@Composable
private fun PhotosPart(photos: PhotosState, model: EditProfileModel, failedToOpen: Boolean, main: PhotoOrigin?, face: FaceCheckUi?, pick: () -> Unit) {
    val language = screenLanguage()
    val guard = rememberMainPhotoGuard(face)
    val first = photos.tiles.firstOrNull { it is PhotoTile.Uploaded }?.key
    EditorHeading(
        brandString(R.string.edit_photos),
        end = brandString(R.string.edit_count, Numerals.format(photos.uploaded.size, language), Numerals.format(photos.max, language)),
        note = brandString(R.string.edit_photos_hint).takeIf { photos.uploaded.size > 1 },
    )
    PhotoMosaic(
        photos,
        onAdd = pick,
        onRetry = model.photos::retry,
        onMove = { from, to -> if (from == 0 || to == 0) guard { model.photos.move(from, to) } else model.photos.move(from, to) },
        onRemove = { key -> if (key == first) guard { model.photos.remove(key) } else model.photos.remove(key) },
        main = main,
    )
    val error = if (failedToOpen) brandString(R.string.onboarding_photos_open_failed) else photosErrorText(photos)
    if (error != null) HelperLine(error, Modifier.padding(top = EditLayout.errorTop), error = true)
    PhotoGuide(Modifier.padding(top = EditLayout.guideTop))
}

/** «درباره‌ی من»: their own words, then the short facts, the job after the first of them. */
@Composable
private fun AboutPart(profile: OwnProfile, fields: List<FieldDef>, onOpen: (EditSheet) -> Unit) {
    EditorHeading(brandString(R.string.edit_about))
    AboutCard(profile.about) { onOpen(EditSheet.About) }
    if (profile.textState == TextState.Rejected) {
        val reason = profile.textRejectReason?.takeIf { it.isNotBlank() }
        HelperLine(
            if (reason != null) brandString(R.string.edit_text_rejected, reason) else brandString(R.string.edit_text_rejected_plain),
            Modifier.padding(top = EditLayout.errorTop),
            error = true,
        )
    }
    val job = OwnFact("job", ProfileIcons.Job, brandString(R.string.edit_work), profile.job?.takeIf { it.isNotBlank() }) { onOpen(EditSheet.Job) }
    val facts = ownFacts(profile, fields) { onOpen(EditSheet.Field(it)) }
    FactCards(facts.take(1) + job + facts.drop(1), Modifier.padding(top = EditorLayout.gap), more = brandString(R.string.edit_more_facts))
}

/** The catalogue's [fields] with their answers. */
@Composable
private fun ownFacts(profile: OwnProfile, fields: List<FieldDef>, onOpen: (Int) -> Unit): List<OwnFact> {
    val language = screenLanguage()
    val separator = brandString(R.string.profile_list_separator)
    val values = profile.fields.associateBy { it.fieldId }
    return fields.map { field ->
        OwnFact("field:${field.id}", fieldIcon(field.key), field.label, fieldValueText(field, values[field.id], language, separator), long = field.kind == "multi") { onOpen(field.id) }
    }
}

/** The questions answered, in writing and by voice, how many there may be, and whether the catalogue still has one of each kind to add. */
internal class OwnQuestions(val written: List<OwnPrompt>, val spoken: List<OwnPrompt>, val max: Int, val writtenLeft: Boolean, val spokenLeft: Boolean) {
    val answered: Int get() = written.size + spoken.size

    /** The sheet that adds an answer: a question still to pick, else the one the team declined, to answer anew. */
    fun next(): EditSheet? = when {
        writtenLeft -> EditSheet.Pick
        spokenLeft -> EditSheet.PickVoice
        else -> written.firstOrNull { it.status == TextState.Rejected }?.let { EditSheet.Answer(it.promptId, it.position) }
            ?: spoken.firstOrNull { it.status == TextState.Rejected }?.let { EditSheet.Voice(it.promptId, it.position) }
    }
}

private fun questionsOf(model: EditProfileModel, catalog: Catalog): OwnQuestions {
    val written = model.prompts()
    val spoken = model.voicePrompts()
    val answered = (written + spoken).map { it.promptId }.toSet()
    val room = answered.size < model.promptsMax()
    val left = catalog.prompts.filter { it.id !in answered }
    return OwnQuestions(
        written = written,
        spoken = spoken,
        max = model.promptsMax(),
        writtenLeft = room && left.any { it.category != VOICE },
        spokenLeft = room && model.recordsVoice && left.any { it.category == VOICE },
    )
}

/** «سؤال‌ها»: each answer on the card it has on the page, in the page's order and tints, then what can still be added. */
@Composable
private fun QuestionsPart(profile: OwnProfile, questions: OwnQuestions, catalog: Catalog, onOpen: (EditSheet) -> Unit) {
    if (!promptsSectionShown(questions.answered > 0, questions.answered, questions.max, questions.writtenLeft, questions.spokenLeft)) return
    val language = screenLanguage()
    val tints = AppTheme.template.tints
    // A question the catalogue no longer offers: its answer stays here, to replace or remove.
    val retired = brandString(R.string.edit_prompt_retired)
    fun question(id: Int): String = catalog.prompts.firstOrNull { it.id == id }?.text ?: retired
    EditorHeading(
        brandString(R.string.edit_prompts),
        end = brandString(R.string.edit_count, Numerals.format(questions.answered, language), Numerals.format(questions.max, language)),
    )
    Column(verticalArrangement = Arrangement.spacedBy(EditorLayout.gap)) {
        questions.spoken.forEach { prompt ->
            OwnVoiceCard(prompt.promptId, question(prompt.promptId), voiceState(prompt), prompt.rejectReason?.takeIf { prompt.status == TextState.Rejected && it.isNotBlank() }) {
                onOpen(EditSheet.Voice(prompt.promptId, prompt.position))
            }
        }
        val colours = ownTints(profile.intention, voice = questions.spoken.isNotEmpty(), questions.written.size)
        questions.written.forEachIndexed { index, prompt ->
            OwnAnswerCard(question(prompt.promptId), prompt.answer.orEmpty(), tints.of(colours[index]), declinedLine(prompt.status, prompt.rejectReason)) {
                onOpen(EditSheet.Answer(prompt.promptId, prompt.position))
            }
        }
        AddQuestions(questions, onOpen)
    }
}

/** «یه سؤال دیگه» (or the first one) and «یه جواب صوتی بذار», whichever there is still room for. */
@Composable
private fun AddQuestions(questions: OwnQuestions, onOpen: (EditSheet) -> Unit) {
    val another = if (questions.answered > 0) brandString(R.string.onboarding_prompts_add) else nextStepTitle(NextStep.Kind.Prompt)
    val written: @Composable (Modifier) -> Unit = { InviteCard(another, AppIcons.Plus, it) { onOpen(EditSheet.Pick) } }
    val spoken: @Composable (Modifier) -> Unit = { InviteCard(brandString(R.string.edit_voice_add), AppIcons.Mic, it) { onOpen(EditSheet.PickVoice) } }
    when {
        questions.writtenLeft && questions.spokenLeft -> PairOfCards(EditorLayout.TWO_INVITES, written, spoken)
        questions.writtenLeft -> written(Modifier.fillMaxWidth())
        questions.spokenLeft -> spoken(Modifier.fillMaxWidth())
    }
}

/** A voice answer's length, and where it stands with the team while others do not hear it. */
@Composable
private fun voiceState(prompt: OwnPrompt): String {
    val length = callDuration(((prompt.audioMs ?: 0) + 999L) / 1_000, screenLanguage())
    return brandString(
        when (prompt.status) {
            TextState.Checking -> R.string.edit_voice_review
            TextState.Rejected -> R.string.edit_voice_rejected
            else -> R.string.edit_voice_answer
        },
        length,
    )
}

/** Why the team declined an answer, or that it did; null while it stands. */
@Composable
private fun declinedLine(status: TextState, reason: String?): String? = when {
    status != TextState.Rejected -> null
    !reason.isNullOrBlank() -> brandString(R.string.edit_not_approved, reason)
    else -> brandString(R.string.edit_not_approved_plain)
}

/**
 * «اطلاعات حساس»: the catalogue's special categories (religion, ...), each
 * answered only once the person allows it (the sensitive-fields consent,
 * asked on the first tap); while it is in effect, «پس گرفتن اجازه» withdraws
 * it, which deletes these answers.
 */
@Composable
private fun SensitivePart(profile: OwnProfile, fields: List<FieldDef>, allowed: Boolean, onOpen: (EditSheet) -> Unit) {
    if (fields.isEmpty()) return
    EditorHeading(brandString(R.string.edit_sensitive), note = brandString(R.string.edit_sensitive_note))
    FactCards(ownFacts(profile, fields) { onOpen(if (allowed) EditSheet.Field(it) else EditSheet.SensitiveAsk(it)) })
    if (allowed) {
        TextAction(brandString(R.string.edit_sensitive_withdraw), { onOpen(EditSheet.SensitiveWithdraw) }, Modifier.padding(top = EditLayout.guideTop), kind = TextActionKind.Destructive)
    }
}

/**
 * «لینک‌ها»: Instagram and Spotify, each while the panel has it on; only the
 * people the account has a conversation with see them.
 */
@Composable
private fun LinksPart(own: ProfileLinks, on: ProfileLinksConfig, onOpen: (EditSheet) -> Unit) {
    if (!on.instagram && !on.spotify) return
    val links = buildList {
        if (on.instagram) {
            add(OwnFact("instagram", ProfileIcons.Handle, brandString(R.string.edit_link_instagram), own.instagram?.let { "$LTR@$it$POP" }, tag = EditTags.INSTAGRAM) { onOpen(EditSheet.Instagram) })
        }
        if (on.spotify) {
            add(OwnFact("spotify", ProfileIcons.Note, brandString(R.string.edit_link_spotify), own.spotifyKind?.let { brandString(spotifyKindText(it)) }, tag = EditTags.SPOTIFY) { onOpen(EditSheet.Spotify) })
        }
    }
    EditorHeading(brandString(R.string.edit_links), note = brandString(R.string.edit_links_note))
    FactCards(links)
}

internal object EditTags {
    const val INSTAGRAM = "edit.link.instagram"
    const val SPOTIFY = "edit.link.spotify"
    const val LINK_FIELD = "edit.link.field"
}

/** The page while the account is read: the ring's card, the photos' places and the first cards. */
@Composable
private fun EditorSkeleton() {
    val t = AppTheme.template
    Column(Modifier.fillMaxSize().padding(start = Space.gutter, end = Space.gutter, top = EditLayout.top)) {
        Box(Modifier.fillMaxWidth().height(EditLayout.skeletonCard).skeleton(RoundedCornerShape(t.radii.xl)))
        Spacer(Modifier.height(EditorLayout.partTop + EditLayout.skeletonHeading))
        MosaicSkeleton()
        Spacer(Modifier.height(EditLayout.cardsTop))
        PairOfCards(
            first = { Box(it.height(EditLayout.skeletonCard).skeleton(RoundedCornerShape(t.radii.xl))) },
            second = { Box(it.height(EditLayout.skeletonCard).skeleton(RoundedCornerShape(t.radii.xl))) },
        )
    }
}

private const val VOICE = "voice"

/** A handle is read from its @ on, whatever way the page reads. */
private const val LTR = "\u2066"
private const val POP = "\u2069"

/** The editor on the design's phone (dp). */
internal object EditLayout {
    /** The least width of a window, at the usual size of type, whose bar holds its title and «پیش‌نمایش» in words. */
    const val BAR_WORDS = 260f
    val top: Dp = 16.dp
    val errorTop: Dp = 10.dp
    /** Between the photos (or their error) and the photo guide under them. */
    val guideTop: Dp = 6.dp
    val cardsTop: Dp = 18.dp
    /** What the page keeps free at its end, and how high it fades above the phone's own bar. */
    val end: Dp = 40.dp
    val fade: Dp = 20.dp
    /** What a skeleton leaves for a card and for a part's heading. */
    val skeletonCard: Dp = 100.dp
    val skeletonHeading: Dp = 58.dp
}

/** Whether [field] is a height in centimetres (shown «۱۷۸ سانت», as on the profile). */
internal fun FieldDef.isCentimetres(): Boolean =
    kind == "number" && (unit.equals("cm", ignoreCase = true) || (unit.isNullOrEmpty() && key == "height"))
