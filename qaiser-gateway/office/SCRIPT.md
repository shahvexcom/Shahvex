# Office campaign scripts

Save the dialogue on the campaign for the selected VICIdial connection. Each admitted call pins its own publication. Editing a campaign changes subsequent calls. The script supplies spoken text and the campaign configuration supplies the inbound group.

For predictable execution, use one labelled line per instruction. Replace the bracketed descriptions below with the intended spoken text. Keep the square brackets around answer constraints, conditions and the optional once-only flag.

```text
Opening: wait for caller
On greeting: "<introduction and first question>"
Question preference: "<ordinary question>"
Qualifying question member [yes]: "<eligibility question>"
Qualifying question region [north|south]: "<conditional question>" [if member=yes]
Transfer consent: "<ask for permission>"
Transfer announcement: "<announcement>"
Transfer failure: "<unavailable line>"
Transfer declined: "<decline closing>"
Closing: "<closing>"
DNC: "<opt-out confirmation>"
Abuse: "<final line>"
Silence: 15/6/5
Silence 1: "<first check>"
Silence 2: "<second check>"
Silence closing: "<final check and closing>"
FAQ
Q: <caller question>
A: "<approved reply>"
```

Use a quoted opening instead of the wait directive to speak first. Question IDs must be unique. A condition references an earlier answer. A qualifying question supports an appended [once only] before its optional condition. Unknown answers never count as passes. Use “Only transfer after qualification” to gate direct transfer requests too. Omit the announcement to disable transfers. The Office adapter prepares routing during the announcement and submits once after playback acknowledgement because native transfer can release the audio leg immediately.

The parser also recognizes the existing BOTS quoted dialogue, numbered FAQs, and selected prose rules. Free-form prose does not guarantee an executable rule. Review new formats with isolated calls before enabling intake. Model selection is limited to approved FAQ answers and cannot trigger terminal actions.
