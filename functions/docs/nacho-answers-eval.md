# Nacho answers-all: running the A/B and 100-question accuracy tests

Branch `feat/nacho-answers-all-1230`. Nothing here calls a paid API unless the real-run flags below are set. Tiny Rufus ran everything against the mock only.

## Files
- `functions/scripts/nacho-answers-eval.js`: `--mode ab` compares `@cf/meta/llama-3.3-70b-instruct-fp8-fast` and `@cf/meta/llama-4-scout-17b-16e-instruct`; `--mode accuracy` scores one model.
- `tests/fixtures/nacho-answers-synthetic.jsonl`: 20 synthetic questions. No live chat was exported.
- `functions/scripts/build-nacho-directions-map.js`: regenerates `functions/data/nacho-directions-map.json` from Chat/DMs' `nacho-directions-map.md`.

## Input format (JSONL, one question per line)
```
{"id":"q1","question":"What is Bitcoin?","expect":"answered","mustInclude":["network"],"mustNotInclude":[],"kids":false}
```
`expect` is one of `answered`, `unsure`, `support`, `cipher`, `offtopic`. `mustInclude`, `mustNotInclude` and `kids` are optional.
Each row is scored **right**, **not_sure** (expected an answer, got the unsure/off-topic line) or **wrong**. The wrong rows are listed for the knowledge base.

For the 100-question test, Projects Manager (or Rufus) puts the masked set of real past chat questions in this format, outside the repo if it holds player text, and passes it with `--input`.

## Mock runs (free)
```
node functions/scripts/nacho-answers-eval.js --mode ab --provider mock
node functions/scripts/nacho-answers-eval.js --mode accuracy --provider mock --input tests/fixtures/nacho-answers-synthetic.jsonl --out /tmp/nacho-acc.json
```

## Real runs (only after Rufus or Phil OKs the spend)
Needs a Cloudflare Workers AI API token with read/run access, set in the shell environment and never written to a file or printed:
```
export NACHO_AI_ALLOW_REAL=1
export CF_ACCOUNT_ID=<cloudflare account id>
export CF_WORKERS_AI_TOKEN=<workers ai token>
node functions/scripts/nacho-answers-eval.js --mode ab --provider workers-ai --allow-spend --input /path/to/questions.jsonl --out /tmp/nacho-ab.json
node functions/scripts/nacho-answers-eval.js --mode accuracy --provider workers-ai --allow-spend --model @cf/meta/llama-3.3-70b-instruct-fp8-fast --input /path/to/masked-100.jsonl --out /tmp/nacho-acc-100.json
```
Without all of `--allow-spend`, `NACHO_AI_ALLOW_REAL=1`, `CF_ACCOUNT_ID` and `CF_WORKERS_AI_TOKEN`, the script exits with code 2 and calls nothing.

Output JSON: per model, counts of right / not_sure / wrong, latency p50 and p95, model call counts, and estimated USD per 1,000 replies, plus the list of wrong rows.

## Cost estimate notes
Cost uses token estimates (about 900 input + 120 output tokens per answer call, about 300 input + 5 output per llama-guard call) and the price table `PRICES` at the top of the script. Check those prices against Cloudflare's current Workers AI pricing before quoting a number. Scale/Saving Costs owns the real cost estimate. The live function itself makes no model call unless `config/nachoAnswers.aiEnabled === true` and the same three env vars are set on the function.

## A/B mode details
By default, A/B mode asks each candidate model to rewrite every grounded answer from the same source, so the two models are directly comparable. Add `--pipeline-only` to measure the live pipeline, where the model is called only when the saved answers, directions map and knowledge base have no direct answer.

## Tests
Run from a temporary Firebase config with Firestore and Auth emulators on non-default ports (not 8085), project `demo-nacho-answers`:
```
NODE_PATH=/workspace/private/bq-functions-deps/node_modules node tests/test-nacho-answers-emulator.js
NODE_PATH=<dir containing @firebase/rules-unit-testing>/node_modules node tests/test-nacho-answers-rules.js
```

## Runtime and configuration
- `onGlobalChatNachoAnswer`: created documents in `global_chat`. Add faction and guild adapters to `CHANNELS` in `functions/src/nachoAnswers/index.js` and register their triggers.
- `onNachoPhilDmReply`: reads only Phil's replies in the DM thread between Nacho and `philUid`.
- `nachoAnswersDaily`: 16:00 ET daily digest and rotation question.
- Server-only config doc `config/nachoAnswers`: `enabled` (kill switch, default false), `philUid`, `model`, `guardModel`, `personalNachoName` ("Pocket Nacho"), `supportLine`, `buddyLive`, `rotationEnabled`, `aiEnabled` (default false), `limits`.
- Before enabling for real, bind the Cloudflare token to the function (Rufus, separately). When the AI provider is off, adults can still get deterministic KB/map answers with local checks. Kids and teens get no reply, including saved and relayed answers, unless llama-guard ran and passed. The public daily rotation also requires llama-guard. Skipped replies are logged without the message content.
- Deploy the Global chat client change in `global-chat.js` together with these functions: it makes the `#app/...` directions links tappable and opens `#chat?m=...` message links. If new `#app/` directions are added to the map, add the same route to `_GC_NACHO_APP_ROUTES` in `global-chat.js`; the emulator test checks that every directions link renders.

- Knowledge base: after rebuilding the Worker KB, copy the changed JSON files from workers/nacho-search/kb/ to functions/data/nacho-kb/. Run node tests/test-nacho-kb-sync.js to check they match.
