# Evidence tables — 22–23 December 2026 PKT


## Confirmed measurements in milliseconds

|Clock or duration|N|Mean|P50|P95|P99|Max|
|---|---|---|---|---|---|---|
|bridgeAcceptanceMs|2934|1590.5|500.0|3323.4|3898.0|4223.0|
|bridgePcmToWriteMs|2763|72.1|50.0|72.0|431.1|6763.0|
|dispatchMs|2934|0.8|0.0|4.0|9.0|230.0|
|dispatchToBridgePcmMs|2763|72.4|2.0|588.7|1022.4|1815.0|
|endpointingMs|2934|1526.2|415.0|3219.0|3768.7|4089.0|
|first-audible-pcm|2763|1569.8|553.0|3693.7|4419.0|5136.0|
|first-pcm-received|2763|1569.0|551.0|3693.7|4416.2|5135.0|
|first-speakable-phrase|2763|1565.8|545.0|3690.5|4377.8|5097.0|
|firstAudioSocketWriteMs|2934|1759.6|763.0|4013.7|4788.4|13346.0|
|hybrid-scripted|2763|1565.6|545.0|3690.5|4377.1|5097.0|
|parakeetMs|2934|28.3|28.0|42.0|58.0|137.0|
|parakeetQueueMs|2934|5.5|5.0|9.0|28.0|71.0|
|parakeetResultMs|2934|1545.8|461.5|3271.0|3802.0|4144.0|
|recognitionMs|2934|64.0|56.0|100.3|248.4|1005.0|
|recognitionQueueMs|2934|0.2|0.0|1.0|1.0|25.0|
|tts-cache-hit|2642|1552.8|522.0|3547.3|4231.8|5097.0|
|endpointMs accepted|2462|1730.0|661.0|3226.0|3795.0|4089.0|
|decisionMs accepted|2462|1791.6|755.0|3354.0|3907.0|4223.0|
|primaryRecognitionMs accepted|2462|13.0|0.0|54.0|72.4|667.0|
|Decision less endpoint|2462|61.7|51.0|103.0|247.2|1006.0|
|First post-age user log to transfer state|88|218.8|1.0|10.6|6392.7|6471.0|
Milestone clocks overlap. Cache-hit and first-* labels are elapsed event markers. The user-to-transfer proxy uses the first logged reply and may span further dialogue.

## Revision evidence, ordered by first start

|Revision prefix|First PKT|Last PKT|Calls|User text|Transferred|Silence route|Pitch review|Zero after 1s with later text|Slow endpoint|
|---|---|---|---|---|---|---|---|---|---|
|1955d68959|2026-12-22T00:00:02|2026-12-22T02:59:00|2583|744|34|0|76|0|0|
|8591de1af2|2026-12-22T03:34:42|2026-12-22T04:04:42|468|64|5|0|5|0|0|
|c7e53b72dd|2026-12-22T04:04:49|2026-12-22T04:05:15|9|3|0|0|0|0|0|
|2d49851b94|2026-12-22T04:05:31|2026-12-22T04:09:34|70|19|0|0|0|0|0|
|a42a345d7d|2026-12-22T04:09:45|2026-12-22T06:52:43|1648|263|9|0|13|0|0|
|2fdedf210b|2026-12-22T07:13:23|2026-12-22T07:21:30|24|0|0|0|0|0|0|
|4bd72947d5|2026-12-22T19:40:35|2026-12-22T20:03:33|37|7|0|0|0|0|0|
|6fdef5c2d1|2026-12-22T20:18:19|2026-12-22T20:32:06|69|13|3|2|0|0|0|
|e0b2f99a66|2026-12-22T20:38:46|2026-12-23T01:31:10|3659|683|163|166|52|5|570|
|61a4441647|2026-12-23T01:31:11|2026-12-23T02:49:06|2347|361|20|0|115|4|317|

## Agent cross-check, current UI versus historical logs

|Agent UUID|UI provider now|Voice now|History label|Calls|User text|Transferred|Silence route|Pitch review|Zero after 1s with later text|Slow endpoint|
|---|---|---|---|---|---|---|---|---|---|---|
|07a8041f-e6a4-4426-bdce-62d9d6aa1839|ollama|lauren|Cerebras|262|58|7|2|8|0|24|
|08f7b867-d6d6-44f2-9547-20c29f8319f3|ollama|lauren|Cerebras|397|86|13|9|9|0|38|
|0ea7d50a-a288-4527-83aa-2dc4ed3a7fc6|ollama|lauren|Cerebras|379|81|9|11|4|0|42|
|16ff72f5-2faa-44c1-a2a4-7a6d496679d1|ollama|lauren|Cerebras|270|60|8|5|9|0|20|
|22d70a05-8e55-4f55-bd33-46acb28972d3|ollama|lauren|Cerebras|412|79|13|13|5|0|37|
|249029ce-1c11-460b-8435-ea1cecc2770b|ollama|lauren|Cerebras|348|69|11|9|6|1|34|
|24f63dec-b79e-45f9-9bce-ae850eaacaaa|groq|lauren|Cerebras|302|54|3|2|11|0|23|
|26c8a843-f50b-4121-824a-2ebe72d9ae2c|groq|lauren|Cerebras|306|62|5|2|7|0|26|
|275e63a2-9dfe-432c-832c-07ea848bb5c4|ollama|lauren|Cerebras|247|53|5|3|5|0|21|
|35e9b141-fcdd-4ea0-9f19-f55131d01bf5|ollama|lauren|Cerebras|385|72|9|6|12|0|26|
|3fb6627d-cb8b-4ad8-a67e-04814099869e|ollama|lauren|Cerebras|402|84|12|11|13|0|43|
|48549a5b-e45d-4107-addb-9b9cbc899aef|groq|lauren|Cerebras|99|12|0|0|2|0|6|
|4d2dc8ec-a22c-45d5-b31f-277ce71b4921|ollama|lauren|Cerebras|380|90|10|8|11|0|46|
|5234782c-36a7-491f-9ce4-eb22315d70c0|groq|lauren|Cerebras|283|46|5|1|3|0|19|
|5e9d699b-166a-435b-b52f-496e1df8b2cb|groq|lauren|Cerebras|304|57|2|1|10|0|20|
|607b782e-0828-4ffb-ad46-411851d36ca0|groq|lauren|Cerebras|291|58|5|2|3|0|22|
|60f05b19-c659-4440-a193-a82282d6113b|groq|lauren|Cerebras|156|26|3|4|7|0|15|
|6e86f724-472f-476c-b7be-c070130cc6c9|groq|lauren|Cerebras|109|23|2|0|2|0|4|
|6f547ce7-c3ef-45da-8254-9cec3629dda8|groq|lauren|Cerebras|322|57|9|3|9|0|20|
|78d5e205-233f-4a1d-8830-83e364e566fa|ollama|lauren|Cerebras|392|79|10|9|7|0|34|
|7ae6c33b-3e08-4b23-80fd-e5e7ff8eabc2|ollama|lauren|Cerebras|257|56|5|4|7|1|10|
|8228bcad-c5f5-4679-b4e9-caffa1f4e0af|groq|lauren|Cerebras|112|18|0|0|3|0|7|
|8acce3ea-bea7-48d1-a4f3-e4162c76781f|groq|lauren|Cerebras|289|55|6|2|7|0|20|
|8f85d395-f0f9-4504-93dc-3fde736ea42b|groq|lauren|Cerebras|133|21|4|4|4|1|10|
|933a85f6-3745-4b35-9b66-3791072901b1|groq|lauren|Cerebras|96|18|0|0|2|0|11|
|933da35a-c42d-47b3-9d04-c6f3757a1988|ollama|lauren|Cerebras|254|41|2|1|4|0|11|
|9ac57378-b794-42c9-908b-dcc60c2c801b|groq|lauren|Cerebras|96|18|0|0|1|0|5|
|9e3da468-596c-47a6-9f53-d81cfafd3ebc|groq|lauren|Cerebras|109|21|1|0|3|1|10|
|a3ec4391-1e6e-485d-8506-1f22ccf8fccd|ollama|lauren|Cerebras|21|1|0|0|0|0|0|
|a598c1e8-6417-4a5b-89ea-4be30fdd9dda|groq|lauren|Cerebras|288|61|6|2|10|0|19|
|b3df9e9d-1387-4269-84e6-d7d29bae510a|ollama|lauren|Cerebras|301|64|9|7|5|1|25|
|b740b891-c977-4206-8b1b-f31b0d4370ab|ollama|lauren|Cerebras|389|76|11|7|8|0|36|
|b7b6040e-4b59-499f-8494-488f3e235e0c|ollama|lauren|Cerebras|402|71|15|12|8|0|34|
|c196d1c0-2864-4669-bb6f-7a2626d41046|ollama|lauren|Cerebras|23|6|0|0|0|0|0|
|c65dfcc2-bfde-4144-8af7-efff2a905dc7|ollama|lauren|Cerebras|263|64|3|4|9|0|20|
|ca763915-b734-4e97-b78a-5b5a5db8aeb1|ollama|lauren|Cerebras|259|56|4|2|5|1|20|
|d2ef423f-ee95-42d1-a09e-bb52d7eef87f|groq|lauren|Cerebras|288|59|5|4|10|0|25|
|d426cd18-0deb-49df-b00e-60c74943b0dc|ollama|lauren|Cerebras|257|50|3|4|6|0|20|
|d53cb787-0cc3-4962-89ca-ba635f90e13e|ollama|lauren|Cerebras|400|80|9|9|10|2|39|
|e9f58ce6-bdfe-49d8-853f-6e55d90641fc|ollama|lauren|Cerebras|18|4|1|0|0|0|0|
|ee15da36-3f8a-4956-a193-4e5134ecdbc9|ollama|lauren|Cerebras|22|2|2|2|0|0|0|
|f03d6a37-eeed-4fc9-8484-14a3769d4980|groq|lauren|Cerebras|95|15|0|0|5|0|7|
|f53dc045-244e-4c10-a298-435db97f03f4|ollama|lauren|Cerebras|22|7|0|0|0|0|0|
|f64c2885-14b6-4651-950b-037847bb774d|groq|lauren|Cerebras|177|34|5|2|6|0|21|
|f83a1ac5-7c98-4df2-9382-cf2c180142c0|groq|lauren|Cerebras|297|53|2|1|5|1|17|

## Overlap at admission latency in ms (P50, P95)

|Group|Calls|User text|Writes|Endpoint|Parakeet|First write|
|---|---|---|---|---|---|---|
|0|24|0|0|-|-|-|
|1|183|42|52|(466.0, 3213.9)|(30.5, 39.8)|(764.5, 3908.4)|
|2|380|89|129|(400.0, 3217.0)|(30.0, 38.2)|(645.0, 3537.8)|
|3|629|143|189|(440.0, 3218.6)|(27.0, 40.6)|(944.0, 3971.0)|
|4|903|178|239|(411.0, 3218.0)|(29.0, 41.0)|(603.0, 4328.4)|
|5|1175|249|344|(424.5, 3218.8)|(28.0, 40.0)|(729.0, 3928.1)|
|6|1319|228|315|(408.0, 3219.0)|(27.0, 41.0)|(661.0, 4119.6)|
|7|1385|267|373|(395.0, 3217.4)|(28.0, 44.4)|(575.0, 3801.4)|
|8|1316|276|357|(391.0, 3220.4)|(28.0, 41.0)|(556.0, 3875.6)|
|9|1121|213|311|(402.0, 3218.5)|(27.0, 43.0)|(558.0, 3900.5)|
|10|820|162|245|(441.0, 3500.6)|(28.0, 42.8)|(954.0, 4115.6)|
|11|596|112|157|(476.0, 3398.4)|(29.0, 43.2)|(1050.0, 3964.0)|
|12|414|74|89|(3205.0, 3218.0)|(27.0, 39.6)|(3307.0, 4116.6)|
|13|258|50|63|(3203.0, 3506.9)|(28.0, 53.6)|(3298.0, 4325.1)|
|14|167|29|29|(3213.0, 3457.8)|(29.0, 51.6)|(3321.0, 4092.4)|
|15|102|23|22|(3214.5, 3686.8)|(25.0, 38.9)|(3320.0, 3990.4)|
|16|58|11|9|(3210.0, 3220.0)|(24.0, 53.4)|(3322.0, 4148.0)|
|17|33|5|4|(3213.0, 3217.2)|(24.0, 32.6)|(3324.5, 3387.8)|
|18|17|2|3|(3203.0, 3208.4)|(31.0, 33.7)|(3321.0, 3368.7)|
|19|12|4|4|(3215.5, 3277.4)|(33.5, 123.0)|(3318.5, 3438.3)|
|20|2|0|0|-|-|-|

## Revision latency in ms (P50, P95)

|Group|Calls|User text|Writes|Endpoint|Parakeet|First write|
|---|---|---|---|---|---|---|
|1955d6|2583|744|1199|(342.0, 495.3)|(29.0, 40.0)|(461.0, 1067.2)|
|2d4985|70|19|32|(343.5, 526.0)|(29.0, 39.3)|(489.5, 1285.8)|
|2fdedf|24|0|0|-|-|-|
|4bd729|37|7|9|(347.0, 1011.8)|(27.0, 33.8)|(467.0, 1136.6)|
|61a444|2347|361|424|(3212.0, 3766.1)|(27.0, 48.8)|(3323.0, 4334.8)|
|6fdef5|69|13|21|(1607.0, 1682.0)|(30.0, 36.0)|(1731.0, 2941.0)|
|8591de|468|64|94|(344.5, 563.6)|(29.5, 41.4)|(472.0, 1027.9)|
|a42a34|1648|263|362|(344.0, 717.6)|(25.0, 39.0)|(470.0, 1072.8)|
|c7e53b|9|3|4|(378.0, 488.2)|(44.0, 46.7)|(745.5, 943.0)|
|e0b2f9|3659|683|789|(3209.0, 3455.2)|(29.0, 44.0)|(3319.0, 4498.2)|

## Caller-channel P95 frame dBFS including quiet periods

|From|Below|Calls|User text|No decisions|Energy rejection|
|---|---|---|---|---|---|
|-101|-40|5636|502|4395|165|
|-40|-34|647|171|201|105|
|-34|-30|456|119|118|120|
|-30|-24|847|271|167|172|
|-24|-18|1231|451|200|80|
|-18|1|2070|643|470|43|

## Decision counts, multiple events per utterance

|Reason|Events|Distinct calls|
|---|---|---|
|low_confidence|8083|4159|
|early_decode_reused|7172|3939|
|adaptive_sip_playback_overlap|3187|1831|
|office_unclear_voice|2769|2096|
|adaptive_sip_primary_confidence_below_floor|2176|1687|
|customer_turn|2023|1586|
|adaptive_sip_corroboration|1966|1535|
|empty_transcript|1472|676|
|adaptive_sip_insufficient_voiced_duration|1010|855|
|adaptive_sip_insufficient_energy|979|685|
|too_short_to_interrupt|448|367|
|qualified_speech|439|307|
|adaptive_sip_speech_pending|325|243|
|adaptive_sip_playback_echo|266|265|
|independent_hello_during_introduction|189|189|
|adaptive_sip_office_disagreement|183|179|
|playback_echo|165|156|
|adaptive_sip_unsupported_single_word|130|122|
|voicemail|120|120|
|too_few_words|99|95|
|adaptive_sip_transcript_invalid|92|81|
|priority_phrase|72|69|
|adaptive_sip_protected_intent|71|66|
|adaptive_sip_silero_no_speech|70|65|
|adaptive_sip_transcript_disagreement|70|70|
|incomplete_fragment|46|4|
|adaptive_sip_negation|45|44|
|backchannel|44|43|
|adaptive_sip_confirmation_confidence_below_floor|37|24|
|waiting_for_continuation|35|34|
|opening_digits|19|17|
|adaptive_sip_confirmation_missing|13|13|
|short_quiet_transcript|8|8|
|below_energy_gate|6|6|
|playback_echo_pcm|4|4|
|adaptive_sip_turn_changed|4|4|
|http_404|4|3|
|caller_declined|4|4|
|adaptive_sip_confirmation_http_503|3|3|
|age_fragment_recovered|2|2|
|adaptive_sip_silero_timeout|2|2|
|adaptive_sip_transfer_or_end_offer|1|1|
|adaptive_sip_confirmation_timeout|1|1|

## Transfer decisions versus end state

|Reason|Age flag|Outcome|Count|
|---|---|---|---|
|script_silence|UNKNOWN|transferred|147|
|regular|PASS|transferred|82|
|script_silence|UNKNOWN|transfer_unconfirmed|10|
|script_silence|UNKNOWN|transfer_failed|10|
|regular|PASS|transfer_unconfirmed|3|
|qualification_speech|UNKNOWN|transferred|2|
|qualification_reply|UNKNOWN|transferred|2|
|customer_requested|absent|transferred|1|
|regular|PASS|transfer_failed|1|
|script_silence|UNKNOWN|sip_leg_closed|1|

## Purpose question cases, generated response prefix only

|Call|Next text|Write records|Outbound after 1s|Outcome|
|---|---|---|---|---|
|9117aded-af7a-4443-bc64-682405aadebb|So! I'm calling to share informa|2|1|hangup_unconfirmed|
|90429ba5-9f4e-49ef-b836-9e436d59677c|none|1|1|sip_leg_closed|
|90459ca6-f2d7-417a-9350-a96021624a69|So! I'm calling to share informa|1|1|sip_leg_closed|
|911050c2-67de-41a5-aefe-2d7e29583742|So! I'm calling to share informa|2|1|sip_leg_closed|
|9102405f-1932-437e-ab0c-13a968bb0afe|So! I'm calling to share informa|2|1|hangup_unconfirmed|
|9107eb32-190d-437a-aaf7-577a2499e80d|So! I'm calling to share informa|1|1|hangup_unconfirmed|
|91052deb-333d-4700-bd75-e57530a7e050|So! I'm calling to share informa|2|1|sip_leg_closed|
|9040f6b0-36a7-4577-bf67-d9e28bdfc66c|No problem at all. Thank you for|1|1|hangup_unconfirmed|
|9044e2bb-7005-4acf-8d71-bbfc5bf6b7a7|none|1|1|sip_leg_closed|
|9045434e-7b78-4b3d-adfe-11451e4ac79a|I don't have verified informatio|1|1|transferred|
|9042b8dc-401f-4950-a255-5af0f64be6b7|none|0|0|hangup_unconfirmed|
|90429c7a-c562-4ff5-b5d1-f66ed10f4327|My purpose is to introduce the c|4|1|transferred|
|9047f542-abdb-4eeb-a262-4edfe445d2ce|none|0|0|sip_leg_closed|
|90494fab-63cb-431a-b47c-ac9663eeaaa7|none|0|0|hangup_unconfirmed|
|9045028a-5fb8-49b7-9ca9-da620fa3e399|none|0|0|hangup_unconfirmed|
|9043c528-1a77-4561-ba90-9028c3ff80da|none|0|0|sip_leg_closed|
|9100e11f-2536-4882-b11e-cf0b29b5bc74|I'm calling to help you explore |2|1|sip_leg_closed|
|9116a1b5-37f8-4217-af06-1862e3c24dee|I'm calling to help you explore |2|1|sip_leg_closed|
|90462110-703b-441b-a721-3d3bbf35bd45|I'm calling to help you explore |1|1|transferred|
|90420a9d-6536-489c-8414-5aa610239465|My purpose is to introduce the c|1|1|transferred|
|912776bb-4a8e-469b-bcfd-d728ca1d5d63|My purpose is to introduce the c|1|1|sip_leg_closed|
|90451197-ef89-4e71-b8d0-157fd0ef2322|I'm calling to help you explore |2|1|hangup_unconfirmed|
|91213822-ed98-40b4-a883-6342f49e3878|none|0|0|hangup_unconfirmed|
|91131dbe-35a5-4eab-9056-b4e6b463d6c3|I'm calling to help you explore |2|1|sip_leg_closed|
|91177731-863c-48a7-b9f4-e9d6fdadffe6|I'm calling to help you explore |1|1|sip_leg_closed|
|90458ff9-8159-41bc-b1f9-7a19b0679e5c|I'm calling to help you explore |2|1|sip_leg_closed|
|904166e7-2854-402f-9fde-275fede17ed1|I'm calling to help you explore |2|1|sip_leg_closed|
|91255150-9bce-44a0-9108-9f1c60172058|none|1|1|hangup_unconfirmed|
|91228a47-5ec7-4411-b4e3-c5500b484765|My purpose is to introduce the c|0|0|sip_leg_closed|
|910036f5-0911-4f3d-9708-ecfe4d348833|My purpose is to introduce the c|0|0|sip_leg_closed|
|9113cf0a-e44a-400a-9c79-f06fcbba635a|My purpose is to introduce the c|1|1|sip_leg_closed|
|9041ebd8-47e0-4114-98c1-de1e20a771e5|none|1|1|hangup_unconfirmed|
|9040d669-9b4f-4007-9b7b-bc727ef1668b|I'm calling to help you explore |1|1|hangup_unconfirmed|
