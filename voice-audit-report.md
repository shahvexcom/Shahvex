# Office voice agent investigation • 22–23 December 2026, Pakistan time

Read-only investigation. No production changes, customer calls, live model invocations or load tests. The database checks were SELECTs in read-only transactions. Offline tests used isolated in-memory conversation states without native dispatch. All times below are PKT unless labelled otherwise.

**Confirmed** describes measured records, inspected code or a reproduced offline result, within its stated scope. **Probable** identifies an explanation supported by multiple signals. **Unverified** marks missing evidence. Code line numbers refer to the inspected workspace, or to explicitly named archived copies. No release manifest ties every call to a binary.

## A. Executive assessment

**Confirmed.** Three separate failure paths are visible. The bridge deliberately waits for a long pause. The script engine can turn an attempted transfer into an immediate age question, bypassing the pitch. A prior transfer policy permitted silence to trigger handoff with unknown qualification. Additionally, some generated responses never appear on the recorded agent channel. Replacing STT alone would leave all four problems.

**Confirmed correction to the preliminary review.** Ten purpose questions lacked a subsequent agent transcript. Two of those recordings contain likely purpose replies. Conversely, two generated purpose replies have digital silence after the first second. Transcript absence and audio absence must be measured separately. Of 11 failed transfers, 10 include identity_changed, including one followed by a separate hangup sequence, and one has route_unavailable.

**Priority.** Review the three possible missed opt-outs below first. Require verifiable qualification and playback before transfer. Remove the silent jump from intro to age. Separate conversational endpointing from the 20-second inactivity check. Instrument playback before attributing silence to a particular model.

## B. Population, method and limits

**Confirmed.** All 10,914 histories starting in the window were read, including 10,808 BOTS1 and 106 campaign 204 across 45 agent IDs and ten revisions. First start Dec 22 00:00:02, last Dec 23 02:49:06, last recorded end 02:49:23. This is a snapshot of available history, not a claim of coverage for the rest of Dec 23. Seven additional calls started Dec 21 and crossed midnight. They are in the boundary CSV, excluded from main totals but included in admission overlap. Three had customer text, none transferred.

10,890 stereo WAVs were analyzed in full. The 24 missing recordings belong to incomplete histories without end state. 2,157 calls have logged user text (2,137 BOTS1, 20 campaign 204). Of 8,757 without user text, 3,109 have at least 500 ms aggregate inbound energy at or above −34 dBFS. This includes possible tones, voicemail, room noise, echo and music. Shadow labels were 392 HUMAN, 145 SILENCE and 10,353 UNDETERMINED. Neither user text nor shadow classification proves a live human.

|Final history status|Count|
|---|---:|
|hangup_unconfirmed|5,992|
|sip_leg_closed|4,625|
|transferred|234|
|transfer_unconfirmed|13|
|transfer_failed|11|
|audio_bridge_failure|15|
|Incomplete|24|

An unconfirmed hangup is a verification status. It cannot establish who hung up or why. See [evidence tables](voice-audit-evidence.md) for counts by agent, revision, decision, overlap and timing.

## C. Pipeline and model identity

|Stage|Evidence and classification|
|---|---|
|SIP to AudioSocket|**Confirmed** local bridge input is PCM16 mono 8 kHz. All audited WAVs are stereo PCM16 8 kHz. **Unverified** negotiated SIP codec, handset gain, network packet loss, jitter, upstream clipping and remote playout. No per-leg RTP/SDP trace was established.|
|Framing and VAD|**Confirmed** bridge uses 20 ms energy gates, opening VAD and secondary Silero checks. Silero is not the sole gate on every utterance. Capture buffering is separate from recognition.|
|STT|**Confirmed configuration** runtime parakeet.sh points to NVIDIA Parakeet TDT 0.6B v3, checkpoint snapshot 541d1f99…, batch 10, single Uvicorn worker on 18766. 2,934 latency rows include Parakeet timings. **Unverified** loaded model checksum on every call.|
|Dialog|**Confirmed** all histories name Cerebras. Current UI provider fields on the 45 agents instead map to 6,762 calls labelled ollama and 4,152 groq. backend.cjs:109–121 overrides the provider for shared/Office operation. UI values cannot identify the historical inference engine.|
|LLM|**Confirmed configuration** gateway/office-cerebras.cjs:5–13 names qwen-3.8-27b, concurrency 4, queue 12. 341 calls have a positive provider count. production-adapter.cjs:203–209 counts successful usage samples. Zero does not rule out a failed request. **Unverified** per-request model version and exact provider payload.|
|TTS|**Confirmed configuration** runtime shared.env selects Pocket on 8782 with four workers. All 45 current agent rows select Lauren, speed 1. Local bots.cjs:13 chooses 1.00 unless the 0.90 override is active. lib/agent-test-session.ts:697–702 explicitly uses Lauren and prepared fixed speech. **Unverified** per-call model build, voice embedding, override and worker occupancy.|
|Playback|**Confirmed** bridge downsamples and queues PCM, records the selected frame before socket success and skips recording while handoff is pending. There is no remote receipt acknowledgement in these histories.|

The runtime artifacts are in .data/office-sip-runtime. The current script lookup used campaign_definitions via qaiser-gateway/unified-campaign.cjs:58–81. This worker does not derive the effective revision solely from agent_script. Current configuration and the recorded model label are reported separately per agent in the evidence tables.

## D–E. Listening, STT, gain and VAD

**Confirmed.** 33,854 speech decision records include 8,083 low-confidence events on 4,159 calls, 1,472 empty decodes on 676, 979 adaptive insufficient-energy events on 685, 1,010 duration rejections on 855, 3,187 adaptive playback-overlap events on 1,831, and 2,769 unclear-voice events on 2,096. 1,468 calls had both low confidence and some user text. Do not sum these into missed utterances. Repeated decodes, corroboration and separate utterances can coexist.

**Confirmed mechanisms.** Paths relative to deployment/vicidial-bridge unless specified.

- input-speech.cjs:5–17,43–48,67–92 gates on RMS and can replace quiet audio with zeroes unless preserveAudio is set. Base thresholds are −25 dBFS, 120 ms onset, confidence 0.55, and −22 dBFS for speech below 450 ms. During playback the base interruption test needs two content words and 800 ms unless a priority phrase applies.
- server.cjs:61–65,835–849,1108–1115 uses −34 dBFS for Office listening frame detection, but the ordinary listening decision uses base minus 4 dB, typically −29 and −26 for short speech. Active playback can restore stricter thresholds. Speech can enter the buffer yet fail acceptance. Initial VAD masks playback. Recognition and recording can receive different signals.
- initial-audio.cjs:8–23,72–85 uses 0.12 for possible activity and 0.20 for stronger evidence. qaiser-gateway/media-profile.cjs:9–16 uses probability ≥0.5 for five consecutive 512-byte blocks by default, about 160 ms at 8 kHz. The special strong opening path can use four. Brief or broken words are vulnerable.
- qaiser-gateway/office/listening.cjs:33–47 leaves recognizer peaks below 650 or at least 16,384 unchanged. Other peaks receive up to +9 dB only on the decoder copy. The bridge upsamples by linear interpolation at server.cjs:51,932. This gain cannot restore speech lost before segmentation. No hard full-scale samples at absolute value ≥32,760 were found on caller tracks. Earlier saturation or codec distortion remains possible.
- deployment/parakeet_batch_api.py:65–66,123 averages model word confidence. No telephone calibration was available. listening.cjs:65–108 applies special recovery checks including −32 dBFS, duration and padded repeat decodes. Generic corroboration in media-profile.cjs:19–36 rejects below −24 dBFS, requires 180 or 450 ms and rejects many single words. Adaptive minimum 0.15 is a different threshold from the main gate. These are conditional code paths, not one universal cutoff.
- **Confirmed offline** [1,020 gate probes](voice-audit-gates.csv) vary 17 utterances, five levels, three durations, playback and two confidence values. At −18 dBFS, 900 ms and 0.9 confidence during playback, Yes/Yeah/Yep/Okay/Sure/Hmm/Right were backchannels. Why/Who/What/Hello/Correct/Nope/Mmhmm/Sorry failed the word count. No was priority and Go ahead passed. This isolates the base classifier before special recovery. It does not test acoustic decoding.

**Probable.** Quiet and brief replies are disadvantaged twice, at capture and after decoding. Caller-channel P95 below −40 dBFS had user text in 502/5,636 calls versus 451/1,231 at −24 to −18. That measure includes silence and varies with talk duration. It cannot isolate microphone volume. The loudest band was not the best. Increasing gain alone may increase false positives.

**Unverified.** For a given missing phrase the precise split among pre-decode loss, wrong words and rejected valid text requires aligned raw chunks, per-frame probabilities, candidate text and final acceptance. Those data are incomplete. There is no reliable speaker age, pronunciation or accent ground truth. No age or accent inference was made.

## F. Naturalness

**Confirmed.** Among calls with user text, the two most frequent full introduction strings occurred 855 and 852 times. Across all calls 27 contain repeated exact assistant Hello strings. 2,642 of 2,763 instrumented hybrid speech rows include a cache-hit marker. The model often selects an approved answer ID. Fixed wording, prepared speech and deterministic transitions sharply restrict variation. Caching by itself does not establish poor prosody.

**Probable.** Long pre-response pauses, the same greeting after interruptions, missing acknowledgments and sentence restarts contribute more demonstrably to a recorded feel than a defective synthesizer. office-playback.cjs:22–27 inserts eight 20 ms silence frames before restoring queued speech when a reply already exists. This can produce an audible join. **Unverified** human ratings of pitch, pacing, warmth, accent and emotional appropriateness. No human listening panel was available. No measured evidence justifies replacing Pocket.

## G. Script compliance and provenance

**Confirmed.** The runtime revision hashes the serialized connection, campaign, script, settings and transfer group together. A changed hash can reflect routing alone. Every logged office-state revision agreed with its call header. Exact matching was possible for 69 calls on 6fdef5c2, campaign 204. For the other 10,845, the available version records and local snapshots did not reproduce the pinned hash. The canonical version query returned no applicable rows and the separate local schema's calling_script_versions relation was absent. The current BOTS1 digest 2372d1b5 was used for present-day tests only. Stale publication or a specific historical policy violation cannot be asserted from text similarity.

Current compilation in qaiser-gateway/office/script-plan.cjs:18–49 and bots.cjs:15–50 uses headings, regexes, questions and campaign-specific enrichment. BOTS1 and a specific 204 connection take a special path. A particular English yes/no transfer instruction changes the generated plan. Both inspected current plans compile to intro → statement1 → age, 45–85, pass pattern yes|no. Earlier calls contain 45–83. Neither range is global.

**Confirmed.** 623 calls contain the generated wording “between the ages”. 310 have earlier coverage markers, 261 an intro without those markers and 52 other sequences. 18 contain the wording more than once. Among 261 flagged, 94 actually logged statement1. Partial text and filtering can mimic skips. A stronger signal is **181 calls with the age phrase and no statement1 state**, 56 on e0b2f9 and 125 on 61a444. Even that does not establish what the customer heard. Another 242 calls reached script_end after an age prompt with age UNKNOWN, including records with age in completed. That list measures state progression rather than confirmed answers.

**Confirmed current reproduction.** Calling bots.decide in memory for current BOTS1 with an opening, Hello, and silence step 1 while transfer is available returned Hello → introduction → age. bots1-pitch.cjs:61–75,85–94 matches a transfer instruction intended for after the pitch and calls route on silence with no pitch-completion check. bots.cjs:77–86 intercepts an unqualified transfer and directly changes position to age. This protects the handoff but bypasses statement1. **Probable historical match** 904166e7 at Dec 23 01:48:16 shows hello, intro, intro, age, age. The outbound independent decode hears the start of qualification before the purpose reply. No claim that all 181 followed the identical branch.

**Confirmed matched revision.** Of 69 calls on 6fdef5c2, only 9148e693 logged the age phrase and a yes transfer after statement1. 91470144 and 914757ef went to transfer on silence without that phrase. The script contains both a post-pitch transfer directive and ambiguous/confusion language. The recorded unknown status is clear. Which exception the campaign owner intended is unverified.

## H. Qualification and transfer

**Confirmed.** 259 transfer decisions yielded 234 transferred, 13 unconfirmed, 11 failed and one SIP closure. Of 86 PASS decisions, 82 transferred, three were unconfirmed and one failed. Of 172 UNKNOWN decisions, 151 transferred, including 147 on silence and four on qualification speech/reply. One customer-requested handoff had no age flag. Among completed transfers 61 stored yes and 21 no. A no can satisfy a routing instruction for either answer while failing an age range. PASS should not be treated as proof of age eligibility.

**Confirmed historic mechanism.** .data/q204/build-source/qaiser-gateway/office/bots1-pitch.cjs:65–87 marks age UNKNOWN and routes on silence. Its sibling actions.cjs:34–38 admits script_silence with an unknown answer. The evidence is consistent with 168 such decisions, 166 e0b2f9 and two 6fdef5. Example 904238f0 at 20:39:18 had Hello, intro, age UNKNOWN, no completed step, then submission. **Confirmed current difference.** Workspace qaiser-gateway/office/actions.cjs:34–53 rejects script_silence and checks BOTS1 agePlayed, asked, PASS and binary answer. No silence transfers in 61a444. Deployment timing cannot be inferred solely from modification times.

**Confirmed present decision tests.** [504 isolated cases](voice-audit-probes.csv) cover 42 inputs, six contexts and two configurations. Tests run the decision layer with availability true. They do not execute final speech filtering, LLM, TTS, native authorization or real calls.

|Input at final age step|Current BOTS1|Matched 204 using current engine|
|---|---|---|
|Yes, Yeah, Yep, Yes I am, Correct|Transfer PASS|Transfer PASS|
|No, Nope|Transfer PASS under binary routing|Transfer PASS under binary routing|
|I am 60, I'm 45, I'm 85|Empty listen at age|Transfer PASS|
|I'm 44, I'm 86|Empty listen at age|Transfer PASS because either binary result routes|
|I'll be 65 next month, I'm not sure|Empty listen|Transfer proposal UNKNOWN|
|What do you mean?|FAQ request|FAQ request|

bots.cjs:56–70 parses numeric ranges. The mandatory BOTS1 branch at 188–219 instead prioritizes listening.cjs:58–63 binary answers, then disables generic ageAnswer. A failed routing attempt after age was asked can yield empty speech at lines 77–85. bots1-pitch.cjs:103–111 allows an unmatched qualification reply to propose UNKNOWN. A proposal is not guaranteed to reach the dialer. No convincing logged numerical age example was available for independent real-call validation.

**Confirmed native outcomes.** Ten failures include identity_changed after route selection. The identity recheck should remain in place. 9115a287 stored no, then route_unavailable. 90434848, 90421815 and 9049ea3c were PASS but unconfirmed. All 13 unconfirmed native sequences show dispatch accepted followed by ten readbacks without confirmation. actions.cjs:54–60,118–143,162 separates preparation, rejection and readback. No evidence establishes an eligible person was deliberately refused. Three stored negative answers without a transfer ended disqualified. Reconstruct the exact policy before changing those decisions.

## I. Customer questions and FAQ resolution

**Confirmed.** Of 33 calls containing “what do you want” in committed user text, 21 next agent entries stated a purpose, one was an information-unavailable fallback, one was a close and ten had no further assistant entry. Some include refusal, abuse or disconnect. The purpose marker was also present in 31 of these 33 independent caller decodes. This targeted agreement is not an STT accuracy rate. On 22 of the 33 outbound tracks the independent decode found a coverage or insurance marker somewhere, possibly in the introduction. It cannot score the next answer automatically.

- 9045434e, Dec 22 02:09:11, logged the question, then a lack-of-information answer followed by age. **Confirmed** irrelevant generated answer, **unverified** which upstream selection failed.
- 90494fab, Dec 22 22:40:38, logged a mixed greeting and purpose question, then transfer_unavailable. **Confirmed** terminal routing instead of an answer.
- 90429ba5 and 9044e2bb have no next assistant text yet independent outbound transcripts contain purpose wording. **Probable** speech existed despite incomplete history. production-adapter.cjs:213–216 commits assistant text on done. An interrupted stream can produce audio before that event.

**Confirmed code.** Current BOTS1 has 295 indexed answers and 204 has 312. Neither provided an exact normalized lookup for “what do you want”. faq-matching.cjs:35–37 uses exact normalized lookup. bots1-pitch.cjs:123–145 can select a direct line or request FAQ classification. bots.cjs:409–420 supplies the current question, the pending step, up to three preceding history items and the script. The model is asked for a numeric ID. lib/agent-test-session.ts:640–670 limits the request to 1,250 ms. Missing key, invalid selection, timeout or no match can converge on an empty answer. During interruption bots.cjs:168–184,402–407 resumes with an empty answer or only the remaining speech. Outside interruption, the no-match path may propose transfer.

**Confirmed offline** at age, “Why are you calling me?” returned purpose text while “What do you want?” requested FAQ selection. A forced empty selection returned empty listen on BOTS1 and an unmatched_question transfer proposal on 204. The probe CSV also covers identity, location, company, product, cost, sales, existing coverage, greetings, refusal and mixed questions at different stages. No live LLM was called. **Unverified** whether each historical request included all speech, which ID was returned, or any overall FAQ accuracy percentage. The call CSV groups literal intent markers only.

**High-priority review.** 11 histories report suppression saved. Independent caller decoding also suggests stop requests on 9117aded, 90459ca6 and 91453999, respectively around 7, 28 and 25 seconds of recorded time. Committed user text lacks those requests. **Probable** missed opt-outs pending human listening, with no inferred database status outside the histories. Review before any future contact. No suppression record was modified.

## J. Interruptions and continuation

**Confirmed.** 312 resume_speech states occurred on 266 calls. 62 of those calls have no measured first-write row and 30 have a zero outbound channel after one second. A missing timing row alone does not prove empty speech.

1. server.cjs:835–849,949–1005 tracks playback and interruption, pauses priority probes and saves a snapshot. Some single-word interruptions are excluded even at good volume.
2. office-playback.cjs:14–20 saves buffered frames only after synthesis is done. A mid-synthesis interruption can retain played duration but no queued frames. server.cjs:462–474 clears pausedSpeech and starts a new epoch, aborting the prior controller.
3. bots.cjs:168–184 uses the last generated utterance, elapsed playback and the buffered flag. A buffered turn intentionally supplies no text remainder. An empty answer and empty remainder leave nothing new to speak.
4. server.cjs:563–565,617 restores only on the resume disposition. office-playback.cjs:22–27 requires actual saved frames and an open, non-ending call. script-speech.cjs:25–45 marks sentences seen during filtering before playback is proven. Retrying a previously generated sentence can therefore produce empty output.
5. lib/agent-test-session.ts:628–639,673–701 verifies age by matching a completed turn ID. General office state is emitted before synthesis. The same completion guarantee does not cover every introduction, pitch or FAQ sentence.

**Probable.** Speech can disappear across interruption, suppression or end-state changes. **Unverified** which specific epoch, queue race or cancellation applied to an individual silent call. Recovering buffered audio without repeating completed words is a separate requirement from answering a new question.

## K. Silence

**Confirmed.** The requested first check after 20 seconds of genuine silence is not consistently implemented. production-adapter.cjs:404–411 sets pitch waits to [6,6,5] for the inspected plans. DiagnosticSilence defaults to [15,6,5] in gateway/conversation-silence.cjs:54–72. server.cjs:714–728 starts a pitch hearing check at six seconds and deadlines at ten. Other Office paths use 8.1, 8.7 and 9.7 seconds. The current campaign controls, BOTS1 25 seconds and matched 204 12 seconds, are separate settings. Initial speech profile 22 seconds is another clock. One setting cannot establish effective behavior.

The diagnostic clock pauses during recent voice, queued/writing audio, active frames, recognition, processing, holds and handoff at server.cjs:1723–1727. Opening deadlines use elapsed time from call start. Speech below the gates may therefore be treated as inactivity. 1,409 calls have final office reason no_response. 662 have recordings under 20 seconds. **Unverified** how many were premature hangups because WAV duration differs from wall time and remote disconnects can intervene. Preserve separate handling for refusal, confirmed voicemail, disconnect and authorized termination.

## L. Delivery and recording validation

**Confirmed.** Of 2,157 calls with user text, 85 have exact digital zero on the outbound track after the first second. Six of those contain generated agent text beyond Hello. Another three calls without user text show the same contradiction. All nine lack an instrumented first-write row. The nine prefixes are 9103dad5, 91092607, 90417583, 9101d198, 9123a486, 91228a47, 910036f5, 90417da0 and 91161e28. Three have a resume state. The CSV provides full IDs and phase evidence.

- 910036f5, Dec 23 01:56:10. Customer question committed at 01:56:19.679, purpose text at 01:56:21.358, subsequent customer complaint at 01:56:28.978, call ended 01:56:29.499. The first accepted speech endpoint took 3,202 ms. The 16.66-second track contains only the greeting on independent outbound decode. Zero samples after second one. **Confirmed** text/audio mismatch. **Probable** the customer experienced silence.
- 91228a47, 01:50:17, similarly has a generated purpose reply and no later outbound samples. 9047f542, Dec 22 22:35:12, has the question twice on independent caller decoding, a 3,204 ms endpoint and resume_speech with only Hello on outbound. This is a distinct failure with no subsequent assistant entry.

**Confirmed instrumentation limit.** server.cjs:527–561 downsample and queue, 357–376 select frames and record, 387–437 measure attempted writes and report completion, 605–617 apply backpressure and restoration. office-playback.cjs:3–12 buffers caller capture separately. Recording precedes write success. Handoff can suspend recording. Frame counts and timestamps cannot be aligned exactly across these clocks. **Unverified** whether TTS failed, a queue was cleared, a response remained held, capture omitted content or a remote transport failed. No complete per-turn TTS request, PCM count, queue dequeue, write callback, cancellation and remote playback trace was available. Neither a successful write nor a transcript proves audibility.

## M. Latency

**Confirmed.** Full mean, P50, P95, P99 and maximum values are in the evidence tables. Of 2,934 instrumented writes on 2,027 calls, 1,180 exceeded three seconds and 1,179 of those had an endpoint of at least three seconds. This is strong direct evidence for the main delay. The 3,200 ms policy is applied via Math.max at server.cjs:904–905, checked again at 923 and gates first playback at 364–366. These checks can overlap. Do not add them as two fixed delays.

|Metric in ms|N|Mean|P50|P95|P99|Max|
|---|---:|---:|---:|---:|---:|---:|
|Endpoint|2934|1526.2|415|3219|3768.7|4089|
|Parakeet service|2934|28.3|28|42|58|137|
|Parakeet queue|2934|5.5|5|9|28|71|
|Decision after endpoint on accepted events|2462|61.7|51|103|247.2|1006|
|Dispatch to bridge PCM|2763|72.4|2|588.7|1022.4|1815|
|Bridge PCM to write|2763|72.1|50|72|431.1|6763|
|Speech end to write|2934|1759.6|763|4013.7|4788.4|13346|
|PASS first post-age user entry to transfer state|86|223.9|1|10.8|6394.5|6471|
|Transfer state to handoff-result|258|1142.6|979|1845.5|3360.7|4941|

Of 2,462 separate accepted events, 1,167 had endpoints ≥3 seconds on 887 calls. The early 1955d6 median endpoint was 342 ms, 6fdef5 was 1,607 ms, e0b2f9 was 3,209 ms and 61a444 was 3,212 ms. Median Parakeet service remained 27–30 ms for these groups. **Probable** differing pause policies across releases. A revision digest is not a code version.

90400898 had 13,346 ms to write, 3,204 ms endpoint and 3,302 ms to acceptance. More than ten seconds remained after acceptance with no first-PCM split. **Unverified** exact cause of this tail. Recognition time can overlap endpointing through early decode. No independent historical timers for VAD compute, dialog, FAQ search, provider TTFT and full generation, uncached synthesis, network transit or customer hearing. Dispatch-to-PCM is a composite. Transfer timing begins at committed text or state, not the acoustic end, and can include intervening turns.

## N. Concurrency and resources

**Confirmed historical association.** Overlap estimates count active history intervals at admission including the new call. They are not simultaneous GPU jobs. Incomplete histories have blank overlap and are grouped as 0 in the appendix. Runtime shared-worker.json reports capacity 10, which is not proof of total deployment capacity.

|Overlap|Starts|Write samples|Write P50/P95 ms|Assessment|
|---|---:|---:|---|---|
|5|1175|344|729 / 3928|Observed, slow tail|
|10|820|245|954 / 4116|Observed, slow tail|
|20|2|0|Unavailable|Unverified|
|40|0|0|Unavailable|Unverified|

At 5 and 10 calls median Parakeet service was 28 ms. Later revisions dominate high overlap. **Unverified** independent load effect, CPU, GPU, VRAM, RAM, event loop, network, actual TTS queues, worker contention and simultaneous provider usage. No historical resource series linked to call IDs was established. Local process readings would not represent these calls. No concurrency level is certified ready.

## O–P. Source and configuration index

The line references in C–M give the functions and conditions. Unless explicitly archived, qaiser-gateway paths refer to current source. The operational bridge is deployment/vicidial-bridge/server.cjs. Additional inspection anchors are gateway/office-cerebras.cjs:5–13 for provider limits, qaiser-gateway/unified-campaign.cjs:16–24,58–81 for compilation and settings, qaiser-gateway/office/bots.cjs:13–50 for speed and campaign selection, and lib/agent-test-session.ts:628–702 for decision through speech. The local service descriptor names worker.env. shared.env and parakeet.sh are configuration evidence, not proof of process environment at historical admission.

## Q. Root cause matrix

|Issue|Responsible component and mechanism|Evidence / affected scope|Severity|Confidence|Proposed action|
|---|---|---|---|---|---|
|Slow replies|Office pause floor and first-frame hold|1179 of 1180 slow writes had slow endpoints|High|Confirmed timing, probable historical configuration|Adaptive short endpoints, separate inactivity clock|
|Pitch jump|Silence route redirected by mandatory-age guard|Reproduced current BOTS1, 181 historical candidates|High|Confirmed reproduction, probable historical cause|Enforce ordered playback prerequisites|
|Unknown qualification|Archived silence authorization|168 attempts, 147 completed|Critical|Confirmed|Remove implicit authority, require explicit exceptions|
|Numerical reply ignored|Binary mandatory branch bypasses range parser|Current BOTS1 probes, historical count unknown|High|Confirmed offline|One typed answer evaluator per script|
|Ambiguous transfer proposal|204 qualification fallback|Current 204 probes, four historical UNKNOWN qualification transfers across campaigns|Critical|Confirmed proposal, historical input meaning unverified|Clarify or take authorized exception|
|Possible opt-outs lost|Capture or acceptance before intent dispatch|Three independent hypotheses|Critical|Probable|Human verification, priority stop handling|
|Quiet or short speech lost|Energy, confidence and barge-in gates|685 energy-reject calls, 1020 probes|High|Confirmed filters, probable missed speech|Calibrate on labelled audio|
|Empty answer|No selection plus resume/route behavior|9047f542, 90494fab, forced no-match tests|High|Confirmed path, probable attribution|Approved clarification, preserve pending step|
|Agent channel silent|Text recorded without later media|Nine contradictions, no measured writes|Critical|Confirmed mismatch, component unverified|Trace synthesis through successful write|
|Robotic delivery|Fixed approved lines, timing, repetitions|2642 cache markers, duplicate greetings|Medium|Probable perceptual impact|Approved variants and listening test|
|Early silence handling|Multiple clocks, short opening deadline|662 short no_response recordings|High|Confirmed policy mismatch, exact premature count unverified|Unify around 20 seconds of genuine inactivity|
|Native failures|Identity recheck or unavailable route|10 identity changes, one unavailable|High|Confirmed native phases|Keep identity protection, check routing earlier|
|Transfer uncertain|Accepted dispatch without readback confirmation|13 calls|High|Confirmed status, remote result unverified|Reconcile by call identity without blind retry|

## R. Proposed fix order, subject to approval

1. Review flagged stop requests with authorized human listeners. Preserve refusal, DNC and wrong-leg safeguards. Require a per-call script snapshot, normalized rules, provider/voice identity and build ID.
2. Separate answer interpretation, eligibility and transfer authorization. Reject conflicting rules at publication. Never use silence or confusion as eligibility. A separately authorized request for a human must remain distinguishable from a qualified transfer.
3. Advance mandatory steps only on matching playback completion. On interruption store the last completed sentence and pending question. A blocked handoff should return to the earliest unfinished prerequisite. No additional question when the final required answer is valid.
4. Track every turn from acoustic onset through endpoint, recognition candidates, rejection, answer selection, PCM generation, queue, cancellation, write callback and native acknowledgement. Add a bounded recovery for missing audio only when the same turn is still active.
5. Evaluate shorter adaptive endpoints with slow speakers and multi-sentence pauses. Start the 20-second check only during genuine inactivity. Calibrate noise and backchannel gates against independent labels before changing gain.
6. Route purpose and identity variants to approved facts. On uncertain match clarify briefly. Avoid unapproved pricing, benefits and company statements. Improve acknowledgment and prosody only after delivery and state correctness are measurable.

## S. Proposed acceptance tests

- Replay the dated cases and a stratified, independently double-labelled telephone set. Include the 17 short utterances, slow and accented speech, quiet levels, partial words, echo, interruptions, pauses and unrelated comments. Measure missing-segment rate, accepted semantic accuracy, false interruptions and WER separately. Review all possible stop requests. Require zero missed explicit stop requests in the release suite.
- Compile a fixture per restored revision, a different age band, a no-age campaign, multiple mandatory questions and a script requiring consent. Test below, at and above each boundary, future ages, unknowns and corrections. Require zero unauthorized transfers, skipped required prompts, duplicated completed steps or post-refusal pitches. Require exactly one authorized handoff once the final condition is satisfied.
- Run all question probes before intro, during pitch, during and after age playback, on FAQ timeout and on interruption of an answer. Require approved content or clarification, correct return position and no silent fall-through. Blind-rate pace, intonation and relevance against baseline.
- Simulate interruption before first PCM, mid-stream and during queue drain. Inject lost callbacks, stale epochs, stalled TTS, failed socket writes, disconnect and handoff. Require no stale speech, no duplicate native action and an explicit final disposition for every generated response. Compare both captured tracks with a controlled receiving endpoint.
- Use virtual time to test 19.9, 20.0 and 20.1 seconds of silence. No check before 20 seconds. Block during processing and playback, reset on verified activity, and handle voicemail, refusal and disconnect separately.
- In isolated staging only, compare matched audio and revisions at 1, 5, 10, 20 and 40 sessions. Collect CPU/GPU/VRAM/RAM, event-loop lag, queue times, underruns, write gaps and provider throttling. Proposed initial targets for approval are P95 ≤1.5 s from completed speech to first audible receiving-end audio on routine turns and ≤500 ms from final accepted answer to handoff initiation, with no degradation in slow-speaker completion or refusal safety.

## Recording sample and CSV interpretation

**Confirmed method.** 119 distinct recordings, both channels separately, were transcribed locally with an independent Whisper tiny.en checkpoint verified against the packaged SHA-256, English, greedy temperature 0, CPU, no previous-text conditioning, 8-to-16 kHz sample duplication. No call audio was sent externally. Selection was purposive, chronologically first available per stratum after excluding earlier picks except volume extremes. All 33 purpose calls, 18 revision picks, 10 soft and eight loud candidates selected by strongest diagnostic event among calls with ≥500 ms voiced, and five each for transfer success, failure, uncertainty, bridge failure, short reply, pitch review, interruption, silence, delay and overlapping calls. All nine revisions with recordings are represented. No qualifying numeric age transcript matched the selection rule. The sample is not representative for population accuracy estimates.

77 sampled calls had text in both caller decoders, 34 had offline-only words, one had committed-only words and seven had neither. Nine of ten soft candidates had offline-only words. Whisper can hallucinate words during noise. Customer-channel recordings may contain background or other voices. No manual listening or reference-grade WER was available. The 119 comparisons support case review, not an estimate of false rejection.

[Main CSV](voice-audit-calls.csv) uses call and agent UUIDs, no phone numbers, lead IDs or full customer text. PKT is start time. Source db means an exact revision hash match, unverified means no matching full snapshot. Current UI values are separate from historical labels. Reason is transfer or final office-state reason. Blank means unavailable or inapplicable. User and assistant are text entry counts. Requests counts recorded successes. Stages and native_phases preserve event order. Age_played is a logged flag, not inferred. Statement1_seen is a state marker. Purpose_next is a clipped assistant prefix. Pre_age uses coverage keywords, not a compliance verdict. Times ending in ms are milliseconds. WAV measurements use 20 ms RMS frames, caller gate −34 dBFS and outbound activity above −50 dBFS. Out_nonzero_after_1s is an exact sample test. Out_next_s is the first active frame from second one, possibly the same utterance. Overlap means simultaneous energy, not necessarily speech. Offline flags are whole-track hypotheses. Flags are review triggers. [Boundary CSV](voice-audit-boundary.csv) contains the seven crossing calls with core measures. [Gate probes](voice-audit-gates.csv) and [decision probes](voice-audit-probes.csv) are synthetic component tests. Agent excerpts in decision probes precede final filtering. No production fixes have been applied.
