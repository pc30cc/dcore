package app.core.feature.hide

import app.core.feature.auth.DialCountry
import app.core.model.Id

/** What somebody did on a page of the list, in words; nothing happens to the list by itself. */
internal class HideHands(private val log: MutableList<String>) : HideSteps {
    override fun write() { log += "write" }
    override fun numberChanged(input: String) { log += "number" }
    override fun countryChanged(country: DialCountry) { log += "country ${country.iso}" }
    override fun nameChanged(name: String) { log += "name" }
    override fun send() { log += "send" }
    override fun closed() { log += "closed" }
    override fun unhide(id: Id) { log += "unhide $id" }
    override fun unhideAll() { log += "unhide all" }
    override fun call(id: Id, name: String?) { log += "call $id $name" }
    override fun again(refused: HideWord.Refused) { log += "again ${refused.about}" }
    override fun told(word: HideWord) { log += "told ${word.about}" }
    override fun read() { log += "read" }
}
