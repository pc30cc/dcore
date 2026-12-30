package app.core.feature.hide

import android.net.Uri
import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.feature.auth.DialCountry
import app.core.feature.auth.PhoneNumbers
import app.core.model.Id
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * What is written in the sheet. It lives in memory while the page does and
 * nowhere else: not in the saved state and not on the disk.
 */
@Immutable
data class HideForm(
    val country: DialCountry,
    val open: Boolean = false,
    /** Digits and a leading `+`. */
    val number: String = "",
    val name: String = "",
    /** Why the number that stands there was not taken. */
    val refusal: HideRefusal? = null,
    /** The contacts could not be opened or read: that is why the sheet is here. */
    val instead: Boolean = false,
    /** The number is on its way, under this one ([HiddenPeople.hide]). */
    val sent: Int? = null,
    /** Nothing more to do here: the sheet goes by itself. */
    val done: Boolean = false,
) {
    /** What is written stands as it is: it is on its way, or has arrived. */
    val busy: Boolean get() = sent != null || done

    override fun toString(): String = "HideForm(…)"
}

/** What a person can do with the list, on its page and in sign-up. */
interface HideSteps {
    /** Opens the sheet a number is written in. */
    fun write()
    fun numberChanged(input: String)
    fun countryChanged(country: DialCountry)
    fun nameChanged(name: String)
    fun send()

    /** The sheet is gone, whoever closed it. */
    fun closed()

    fun unhide(id: Id)
    fun unhideAll()
    fun call(id: Id, name: String?)
    fun again(refused: HideWord.Refused)
    fun told(word: HideWord)
    fun read()
}

/**
 * The page's own part of «پنهان از آشناها»: the sheet a number is written in,
 * and what comes back from the contacts. The list itself is the app's
 * ([HiddenPeople]) and goes on when the page is left.
 */
class HideModel(
    private val hidden: HiddenPeople,
    /** Where the number field starts. */
    private val home: DialCountry,
    /** The app is for one country: every number is one of its own. */
    private val oneCountry: Boolean,
    private val contact: suspend (Uri) -> PickedNumber?,
) : ViewModel(), HideSteps {

    val list: StateFlow<HiddenList> = hidden.list

    private val _form = MutableStateFlow(HideForm(home))
    val form: StateFlow<HideForm> = _form.asStateFlow()

    init {
        // What went well while nobody was looking needs no word any more; what did not is still to be told.
        hidden.list.value.words.filter { it is HideWord.Done || it is HideWord.There }.forEach(hidden::told)
        viewModelScope.launch {
            combine(hidden.list, _form) { list, form -> list.words.firstOrNull { it.about == form.sent } }.filterNotNull().collect(::answered)
        }
    }

    fun open() = hidden.open()

    override fun read() = hidden.read()

    override fun write() = _form.update { it.copy(open = true) }

    override fun numberChanged(input: String) = _form.update { form ->
        if (form.busy) return@update form
        val number = HideNumbers.field(input, form.country, oneCountry)
        val country = if (oneCountry) form.country else PhoneNumbers.international(number)?.first ?: form.country
        form.copy(number = number, country = country, refusal = null, instead = false)
    }

    override fun countryChanged(country: DialCountry) = _form.update { form ->
        if (form.busy) return@update form
        // What is written at home stays; a code typed before it gives way to the country's.
        val number = PhoneNumbers.international(form.number)?.second ?: form.number
        form.copy(country = country, number = number, refusal = null)
    }

    override fun nameChanged(name: String) = _form.update { it.copy(name = name.take(HiddenPeople.NAME_MOST)) }

    override fun send() {
        val form = _form.value
        if (form.busy || form.refusal?.ofNumber == true) return
        when (val number = HideNumbers.read(form.number, form.country, oneCountry)) {
            is HideNumber.Whole -> _form.value = form.copy(sent = hidden.hide(number.e164, form.name), refusal = null, instead = false)
            HideNumber.Short, HideNumber.Wrong -> _form.value = form.copy(refusal = HideRefusal.Number)
        }
    }

    override fun closed() {
        val form = _form.value
        // In a full list the number waits for the room the person is about to make; any other is not kept a moment longer than it is needed.
        _form.value = if (form.refusal == HideRefusal.Full) form.copy(open = false, done = false, refusal = null) else HideForm(home)
    }

    /** The person chose [row] in their contacts. */
    fun picked(row: Uri) {
        viewModelScope.launch {
            val picked = contact(row)
            val number = picked?.let { HideNumbers.read(it.number, home, oneCountry) }
            if (number is HideNumber.Whole) {
                hidden.hide(number.e164, picked.name)
            } else {
                // A phone at home, or half a number: here it can be put right.
                _form.value = HideForm(
                    home,
                    open = true,
                    number = HideNumbers.field(picked?.number.orEmpty(), home, oneCountry),
                    name = picked?.name.orEmpty().takeUnless(HideNumbers::isNumber).orEmpty(),
                    refusal = HideRefusal.Number.takeIf { picked != null },
                    instead = picked == null,
                )
            }
        }
    }

    /** There are no contacts to choose from on this phone. */
    fun missing() {
        _form.value = HideForm(home, open = true, instead = true)
    }

    override fun unhide(id: Id) {
        hidden.unhide(id)
    }

    override fun unhideAll() {
        hidden.unhideAll()
    }

    override fun call(id: Id, name: String?) = hidden.call(id, name)

    override fun again(refused: HideWord.Refused) {
        hidden.again(refused)
    }

    override fun told(word: HideWord) = hidden.told(word)

    /** What was sent from the sheet is answered: a good word is the page's to say; what is wrong with the number stands at the number. */
    private fun answered(word: HideWord) {
        val why = (word as? HideWord.Refused)?.why
        _form.update {
            when (why) {
                // The page has the words for these, over the list they are about.
                null, HideRefusal.Full, HideRefusal.Off -> it.copy(sent = null, done = true, refusal = why)
                else -> it.copy(sent = null, refusal = why)
            }
        }
        if (why != null && why != HideRefusal.Full && why != HideRefusal.Off) hidden.told(word)
    }
}
