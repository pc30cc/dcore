package app.core.feature.onboarding

import androidx.annotation.StringRes
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.TemplateTints
import app.core.ui.theme.Tint

/**
 * What makes a good photo at a glance: two drawings that do, with a check,
 * and two that do not, with a cross, and a word or two about each. With large
 * text the words get the room beside a drawing instead of under it.
 */
@Composable
internal fun PhotoExamples(modifier: Modifier = Modifier) {
    val beside = LocalDensity.current.fontScale > ExampleLayout.BESIDE_FROM
    val rows = if (beside) PhotoExample.entries.chunked(2) else listOf(PhotoExample.entries)
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(ExampleLayout.gap)) {
        for (row in rows) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(ExampleLayout.gap)) {
                for (example in row) Example(example, beside, Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun Example(example: PhotoExample, beside: Boolean, modifier: Modifier) {
    val t = AppTheme.template
    val words = brandString(example.words)
    val said = brandString(if (example.good) R.string.photo_guide_good else R.string.photo_guide_bad, words)
    val whole = modifier.clearAndSetSemantics { contentDescription = said }
    if (beside) {
        Row(whole, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(ExampleLayout.gap)) {
            Drawing(example, Modifier.width(ExampleLayout.small))
            Text(words, style = t.type.caption, color = t.colors.text2, modifier = Modifier.weight(1f))
        }
    } else {
        Column(whole, horizontalAlignment = Alignment.CenterHorizontally) {
            Drawing(example, Modifier.fillMaxWidth())
            Text(words, style = t.type.caption, color = t.colors.text2, textAlign = TextAlign.Center, modifier = Modifier.padding(top = ExampleLayout.wordsTop))
        }
    }
}

/** The drawing as a small photo, and on its lower edge whether it is a good one. */
@Composable
private fun Drawing(example: PhotoExample, modifier: Modifier) {
    val t = AppTheme.template
    val tint = example.tint(t.tints)
    val sketch = remember(example, tint) { Sketch(tint) }
    Box(modifier.padding(bottom = ExampleLayout.mark / 2), contentAlignment = Alignment.BottomCenter) {
        Canvas(Modifier.fillMaxWidth().aspectRatio(PAGE_WIDTH / PAGE_HEIGHT).clip(RoundedCornerShape(ExampleLayout.corner)).background(tint.fill)) {
            withTransform({ scale(size.width / PAGE_WIDTH, size.width / PAGE_WIDTH, Offset.Zero) }) { example.draw(this, sketch) }
        }
        Box(
            Modifier
                .offset(y = ExampleLayout.mark / 2)
                .size(ExampleLayout.mark)
                .background(if (example.good) t.colors.onlineText else t.colors.error, CircleShape)
                .border(ExampleLayout.ring, t.colors.bg, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                if (example.good) AppIcons.CheckHeavy else AppIcons.CloseBold,
                contentDescription = null,
                tint = t.colors.bg,
                modifier = Modifier.fillMaxSize().padding(ExampleLayout.sign),
            )
        }
    }
}

/** The four drawings: a clear face and somebody at what they love, then a hidden face and a group nobody can tell apart. */
internal enum class PhotoExample(val good: Boolean, @param:StringRes val words: Int, val tint: (TemplateTints) -> Tint, val draw: DrawScope.(Sketch) -> Unit) {
    Face(true, R.string.photo_guide_example_face, { it.violet }, {
        part(SUN, it.far)
        person(it, LONG_HAIR)
    }),
    Doing(true, R.string.photo_guide_example_doing, { it.mint }, {
        part(SUN, it.far)
        part(MOUNTAINS, it.far)
        part(MEADOW, it.middle)
        climber(it)
    }),
    Hidden(false, R.string.photo_guide_example_hidden, { it.sand }, {
        person(it, SHORT_HAIR, face = false)
        part(MASK, it.middle)
        part(MASK_FOLDS, it.ink, line = 1f)
        part(GLASSES, it.deep)
        part(CAP, it.ink)
        part(PEAK, it.deep)
    }),
    Group(false, R.string.photo_guide_example_group, { it.rose }, {
        for ((hair, x, scale) in FRIENDS) {
            withTransform({ translate(x, PAGE_HEIGHT * (1f - scale)); scale(scale, scale, Offset.Zero) }) { person(it, hair) }
        }
        // The question mark turns with the page: «؟» where it is read from the right.
        val back = layoutDirection == LayoutDirection.Rtl
        withTransform({ if (back) scale(-1f, 1f, Offset(PAGE_WIDTH / 2f, 0f)) }) {
            part(QUESTION, it.ink, line = 3.2f)
            part(QUESTION_DOT, it.ink)
        }
    }),
}

/** The colours of a drawing, all of them out of one tint. */
internal class Sketch(tint: Tint) {
    val ink = tint.ink
    val far = tint.ink.copy(alpha = 0.18f)
    val middle = lerp(tint.fill, tint.ink, 0.42f)
    val deep = lerp(tint.ink, Color.Black, 0.45f)
    val skin = lerp(tint.ink, Color.White, 0.86f)
}

/** Head and shoulders, the hair behind and over the forehead, and a smile unless something hides the [face]. */
private fun DrawScope.person(sketch: Sketch, hair: Hair, face: Boolean = true) {
    part(hair.behind, sketch.deep)
    part(NECK, sketch.skin)
    part(SHOULDERS, sketch.ink)
    part(HEAD, sketch.skin)
    part(hair.front, sketch.deep)
    if (!face) return
    part(EYES, sketch.deep)
    part(CHEEKS, sketch.ink.copy(alpha = 0.3f))
    part(SMILE, sketch.deep, line = 1.7f)
}

/** Somebody on a mountain with a rucksack and both arms up. */
private fun DrawScope.climber(sketch: Sketch) {
    part(RUCKSACK, sketch.deep)
    part(ARMS, sketch.ink, line = 4.6f)
    part(HANDS, sketch.skin)
    part(LEGS, sketch.deep, line = 5f)
    part(TORSO, sketch.ink)
    part(SMALL_HEAD, sketch.skin)
    part(SMALL_HAIR, sketch.deep)
    part(SMALL_EYES, sketch.deep)
    part(SMALL_SMILE, sketch.deep, line = 1.1f)
}

/** One shape in [color], filled or, with a [line], drawn as one with round ends. */
private fun DrawScope.part(shape: Path, color: Color, line: Float = 0f) =
    drawPath(shape, color, style = if (line > 0f) Stroke(line, cap = StrokeCap.Round, join = StrokeJoin.Round) else Fill)

private class Hair(val behind: Path, val front: Path)

// The drawings' own page, and their shapes on it.
private const val PAGE_WIDTH = 60f
private const val PAGE_HEIGHT = 75f

private fun shape(d: String): Path = PathParser().parsePathString(d).toPath()
private fun circle(x: Float, y: Float, r: Float) = "M${x - r},${y}a$r,$r 0 1,0 ${2 * r},0a$r,$r 0 1,0 ${-2 * r},0z"

private val SUN = shape(circle(46f, 14f, 8f))
private val HEAD = shape("M19,27C19,19.5 24,16 30,16C36,16 41,19.5 41,27V32C41,40 36,45.5 30,45.5C24,45.5 19,40 19,32Z")
private val NECK = shape("M25.5,41H34.5V54C34.5,58.5 25.5,58.5 25.5,54Z")
private val SHOULDERS = shape("M4,75C4,62.5 13,56.8 23.5,55C25,60 35,60 36.5,55C47,56.8 56,62.5 56,75Z")
private val EYES = shape(circle(25.2f, 32f, 1.5f) + circle(34.8f, 32f, 1.5f))
private val CHEEKS = shape(circle(22.8f, 36.4f, 2.3f) + circle(37.2f, 36.4f, 2.3f))
private val SMILE = shape("M26,38C27.6,40.8 32.4,40.8 34,38")
private val LONG_HAIR = Hair(
    behind = shape("M30,9.5C18.5,9.5 12.5,18.5 12.5,30V50C12.5,56 16.5,59 21,59H39C43.5,59 47.5,56 47.5,50V30C47.5,18.5 41.5,9.5 30,9.5Z"),
    front = shape("M18,30C17,18 23,12.5 31,12.5C38.5,12.5 43,18 42,30C38.6,27.6 35.2,24 33.2,19.8C30.2,25 24,28.8 18,30Z"),
)
private val SHORT_HAIR = Hair(
    behind = shape("M30,11.5C21.5,11.5 17,17 17,25V33H43V25C43,17 38.5,11.5 30,11.5Z"),
    front = shape("M17.8,28C16.5,17 22.5,12 30.5,12C38,12 43.5,17 42.2,28C40.6,25.6 39.6,23.6 39.2,21.4C33.5,23.4 24.6,23 20.8,20.8C20.6,23.4 19.4,26 17.8,28Z"),
)

private val MOUNTAINS = shape("M-6,64L17,28L29,46L41,31L68,66V75H-6Z")
private val MEADOW = shape("M-2,75V67C12,60 46,59 62,66V75Z")
private val RUCKSACK = shape("M23,40H37C39.6,40 41,41.6 41,44V57H19V44C19,41.6 20.4,40 23,40Z")
private val ARMS = shape("M24.6,43L15,31.5M35.4,43L45,31.5")
private val HANDS = shape(circle(14.2f, 30.4f, 2.5f) + circle(45.8f, 30.4f, 2.5f))
private val LEGS = shape("M26.4,60V72M33.6,60V72")
private val TORSO = shape("M25,40H35C37.4,40 38.6,41.4 38.6,43.6V61H21.4V43.6C21.4,41.4 22.6,40 25,40Z")
private val SMALL_HEAD = shape(circle(30f, 31f, 7f))
private val SMALL_HAIR = shape("M22.8,31.4C22,25 26,22.6 30.2,22.6C34.6,22.6 38,25 37.2,31.4C35,30 33.2,28.6 32.2,26.8C29.8,29.4 26.4,31 22.8,31.4Z")
private val SMALL_EYES = shape(circle(27.5f, 32.4f, 0.95f) + circle(32.5f, 32.4f, 0.95f))
private val SMALL_SMILE = shape("M27.9,34.9C28.9,36.3 31.1,36.3 32.1,34.9")

private val MASK = shape("M19.4,37C24,34.8 36,34.8 40.6,37V39.5C40.6,45 36,48 30,48C24,48 19.4,45 19.4,39.5Z")
private val MASK_FOLDS = shape("M24,40.4H36M25,43.4H35")
private val GLASSES = shape("M18.6,28.6H29.2V31.6C29.2,35 27,36.8 24.2,36.8C21,36.8 18.6,35 18.6,31.6ZM30.8,28.6H41.4V31.6C41.4,35 39,36.8 35.8,36.8C33,36.8 30.8,35 30.8,31.6ZM28,28.6H32V30.4H28Z")
private val CAP = shape("M16.6,25.6C16.6,14.6 22.4,10 30,10C37.6,10 43.4,14.6 43.4,25.6Z")
private val PEAK = shape("M15.4,24H46C49,24 51.6,25.6 52,28C46,27.4 40,27.6 32,27.6H15.4C13.2,27.6 13.2,24 15.4,24Z")

/** The friends of the group: each one's hair, how far from the left they stand, and how large; the one in front last. */
private val FRIENDS = listOf(Triple(SHORT_HAIR, -9f, 0.66f), Triple(LONG_HAIR, 30f, 0.66f), Triple(SHORT_HAIR, 8f, 0.74f))
private val QUESTION = shape("M25.4,9C25.4,5.4 27.8,3.6 30.2,3.6C33,3.6 35,5.4 35,8C35,11.4 30.2,11.4 30.2,14.6")
private val QUESTION_DOT = shape(circle(30.2f, 19.4f, 1.9f))

private object ExampleLayout {
    val gap = 8.dp
    val corner = 14.dp
    val wordsTop = 6.dp

    /** From this text size on, a word needs more room than there is under a drawing, and the drawings are this wide. */
    const val BESIDE_FROM = 1.25f
    val small = 56.dp

    val mark = 22.dp
    val ring = 2.dp
    val sign = 5.5.dp
}
