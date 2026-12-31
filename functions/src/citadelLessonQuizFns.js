'use strict';

// Firebase wiring for the Citadel lesson check. Logic: citadelLessonQuiz.js.
// NEVER DEPLOYED: Rufus deploys by name only, after review, Red Team and
// Security sign-off. Same App Check gate as claimLessonParts. No secrets and
// no service account. The private bank file must be copied into
// functions/private-bank/ before a deploy (see functions/private-bank/README.md).

const core = require('./citadelLessonQuiz');
const bank = require('./citadelQuizBank');

function factory(functionsV1, opts) {
    const shopService = opts.shopService;

    function service() {
        return core.createLessonQuizService({
            db: opts.db,
            nowMs: Date.now,
            shopService: shopService(),
            getBank: bank.getBank,
            log: function (msg) { console.log(msg); },
        });
    }

    const onCallApp = functionsV1.runWith({ enforceAppCheck: true }).https.onCall;

    // Input { lessonPartId } only. Returns 5 questions without answers.
    const issueLessonQuiz = onCallApp(async function (data, context) {
        return service().issue(context, data);
    });
    // Input { quizId, answers } only. Grades on the server; grants once.
    const submitLessonQuiz = onCallApp(async function (data, context) {
        return service().submit(context, data);
    });

    return { issueLessonQuiz: issueLessonQuiz, submitLessonQuiz: submitLessonQuiz, service: service };
}

module.exports = { factory };
