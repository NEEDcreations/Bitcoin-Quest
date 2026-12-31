/* Draft chat UI for audio rooms. Loaded only after the player opens Live.
 * Display only: audio-rooms.js and the server keep all access decisions. */
(function () {
    'use strict';
    if (window.bqAudioRoomUI) return;
    var core = window.bqAudioRooms && window.bqAudioRooms.ui;
    if (!core) return;
    var state = core.state;
    var entry = window.bqAudioChatEntry;

    var view = 'closed', expanded = false, panel = null, mini = null, live = null;
    var rooms = [], room = {}, roomId = null, checking = false, listError = false;
    var message = null, subview = null, micState = '', conn = 'idle', slow = false;
    var slowTimer = null, timer = null, hiddenAt = 0, retrying = false;
    var tracks = {}, mapping = { mid: {}, pending: [] }, levels = {}, localMuted = {};
    var analysers = {}, previous = null, reactionsReady = false, visibleEls = new Set();
    var observer = null, statsBusy = false, ticks = 0, audioBlocked = false;
    var creating = false, createDraft = '', createTopic = '', loadSeq = 0;
    var handBusy = false, greeting = false, lastFocus = null;
    var hostNotice = '', hostNoticeSeq = 0;

    var CONFIG = { fallbackVisibleSpeakers: 6 }; // Default only; server limits.maxSpeakers takes precedence.
    var CSS = "#chatOverlay.bq-audio-expanded #bqAudioChatEntry.bqac-entry,#chatOverlay.bq-audio-expanded>#chatOverlayBody #bqAudioLiveBtn{display:none!important}\n.bq-audio-ui button,.bq-audio-ui input,.bq-audio-ui select,.bq-audio-ui textarea{font-family:inherit;font-size:14px}\n.bq-audio-ui button{cursor:pointer;color:inherit}\n.bq-audio-ui button:focus-visible,.bq-audio-ui input:focus-visible,.bq-audio-ui select:focus-visible,.bq-audio-ui textarea:focus-visible,.bq-audio-ui a:focus-visible{outline:3px solid var(--focus);outline-offset:2px}\n.bq-audio-ui svg.i{width:20px;height:20px;flex:none;vertical-align:middle}\n.bq-audio-ui .channel{display:flex;align-items:center;gap:6px;padding:5px 10px;height:60px;flex:none;border-bottom:1px solid var(--line)}\n.bq-audio-ui .selectwrap{position:relative;flex:1;min-width:0}\n.bq-audio-ui .selectwrap select{appearance:none;width:100%;height:44px;padding:0 26px 0 9px;border-radius:10px;background:var(--bg);color:var(--text);border:1px solid var(--border);font-size:13px;text-overflow:ellipsis}\n.bq-audio-ui .selectwrap svg{position:absolute;right:6px;top:13px;width:18px;height:18px;pointer-events:none}\n.bq-audio-ui .channel>label{font-size:12px;font-weight:700;color:var(--muted)}\n.bq-audio-ui .livepill{display:flex;align-items:center;gap:6px;height:48px;flex:none;border:1px solid var(--blue);background:var(--bluebg);color:var(--head);border-radius:14px;padding:3px 9px;text-align:left;line-height:1.15}\n.bq-audio-ui .livepill.active{box-shadow:inset 0 0 0 1px var(--blue)}\n.bq-audio-ui .livepill b{display:block;font-size:13px;white-space:nowrap}\n.bq-audio-ui .livepill small{display:block;font-size:12px;color:var(--text);white-space:nowrap}\n.bq-audio-ui .livepill svg{color:var(--blue);width:18px;height:18px}\n.bq-audio-ui .count{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 5px;border-radius:10px;background:var(--side);font-size:12px;margin-left:3px}\n.bq-audio-ui .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:44px;min-width:44px;padding:7px 12px;border-radius:12px;border:1px solid var(--border);background:var(--side);color:var(--text);font-weight:700;line-height:1.15;text-align:center;flex-shrink:0}\n.bq-audio-ui .btn.primary{background:#f7931a;border-color:#f7931a;color:#1a1208}\n.bq-audio-ui .btn.ghost{background:transparent;border-color:transparent;color:var(--text)}\n.bq-audio-ui .btn.danger{color:var(--danger);border-color:var(--dangerline);background:transparent}\n.bq-audio-ui .btn.dangerfill{background:#b91c1c;border-color:#b91c1c;color:#fff}\n.bq-audio-ui .btn.full{width:100%}\n.bq-audio-ui .btn.icon{padding:0;width:44px;height:44px}\n.bq-audio-ui .btn.stack{flex-direction:column;gap:1px;padding:5px 10px}\n.bq-audio-ui .btn.stack small{font-size:12px;font-weight:600}\n.bq-audio-ui .btn:active{transform:scale(.97)}\n.bq-audio-ui .row{display:flex;align-items:center;justify-content:space-between;gap:8px}\n.bq-audio-ui .grow{flex:1;min-width:0}\n.bq-audio-ui .muted{color:var(--muted)}\n.bq-audio-ui .small{font-size:12px;line-height:1.35}\n.bq-audio-ui p{margin:0}\n.bq-audio-ui h1,.bq-audio-ui h2,.bq-audio-ui h3{color:var(--head);margin:0;line-height:1.2}\n.bq-audio-ui .entry{margin:8px 10px 0;padding:10px;border:1px solid var(--border);border-radius:14px;background:var(--side);flex:none}\n.bq-audio-ui .entry h2{font-size:15px}\n.bq-audio-ui .entrytop{display:flex;align-items:center;gap:8px;margin-bottom:8px}\n.bq-audio-ui .entryactions{display:flex;gap:8px}\n.bq-audio-ui .entryactions>.primary{flex:1.45}\n.bq-audio-ui .entryactions>.btn{flex:1;padding-left:6px;padding-right:6px}\n.bq-audio-ui .emojiIcon{width:38px;height:38px;border-radius:12px;background:var(--bluebg);color:var(--blue);display:grid;place-items:center;flex:none;font-size:22px}\n.bq-audio-ui .input{width:100%;min-width:0;height:44px;border:1px solid var(--border);border-radius:12px;background:var(--bg);color:var(--text);padding:0 12px;font-size:16px}\n.bq-audio-ui .mini{flex:none;margin:0 8px;padding:6px;border:1px solid var(--blue);border-radius:14px;background:var(--side);box-shadow:0 -4px 18px rgba(0,0,0,.2);display:flex;align-items:center;gap:6px;position:relative;z-index:5}\n.bq-audio-ui .miniopen{display:flex;align-items:center;gap:8px;flex:1;min-width:0;min-height:48px;text-align:left;background:none;border:0;padding:0 2px}\n.bq-audio-ui .miniopen b,.bq-audio-ui .miniopen small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.bq-audio-ui .miniopen b{font-size:13px;color:var(--head)}\n.bq-audio-ui .miniopen small{font-size:12px;color:var(--muted);margin-top:2px}\n.bq-audio-ui .scroll{flex:1;min-height:0;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px}\n.bq-audio-ui .section{font-size:12px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}\n.bq-audio-ui .roomcard{padding:14px;border:1px solid var(--border);border-radius:16px;background:var(--side);display:flex;flex-direction:column;gap:10px;flex:none}\n.bq-audio-ui .roomcard h2{font-size:19px}\n.bq-audio-ui .tag{display:inline-flex;align-items:center;gap:5px;border-radius:999px;padding:3px 8px;background:var(--bluebg);color:var(--blue);font-size:12px;font-weight:700;line-height:1.3;white-space:nowrap}\n.bq-audio-ui .tag.neutral{background:var(--card2);color:var(--text)}\n.bq-audio-ui .tag svg{width:14px;height:14px}\n.bq-audio-ui .stackav{display:flex;align-items:center;padding-left:6px}\n.bq-audio-ui .stackav .av{margin-left:-6px;box-shadow:0 0 0 2px var(--side)}\n.bq-audio-ui .roomhead{padding:10px 12px;border-bottom:1px solid var(--line);flex:none;display:flex;flex-direction:column;gap:6px}\n.bq-audio-ui .roomhead h1{font-size:20px;overflow-wrap:anywhere}\n.bq-audio-ui .backline{display:flex;align-items:center;justify-content:space-between;gap:6px}\n.bq-audio-ui .backline .btn{padding-left:6px;padding-right:8px}\n.bq-audio-ui .stage{background:var(--side);border:1px solid var(--line);border-radius:18px;padding:12px 6px 10px;display:flex;flex-direction:column;gap:10px;flex:none;position:relative}\n.bq-audio-ui .stage>.row{padding:0 6px}\n.bq-audio-ui .people{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px 4px;justify-items:center}\n.bq-audio-ui .person{display:flex;flex-direction:column;align-items:center;gap:3px;min-width:0;width:100%;min-height:44px;background:none;border:0;padding:2px 0;color:var(--text)}\n.bq-audio-ui .av{position:relative;width:54px;height:54px;border-radius:50%;display:inline-grid;place-items:center;flex:none;background:#312e81;color:#fff;font-weight:800;font-size:21px;border:1px solid rgba(255,255,255,.15)}\n.bq-audio-ui .av.c2{background:#164e63}\n.bq-audio-ui .av.c3{background:#701a75}\n.bq-audio-ui .av.c4{background:#1e40af}\n.bq-audio-ui .av.c5{background:#9d174d}\n.bq-audio-ui .av.c6{background:#334155}\n.bq-audio-ui .av.sm{width:34px;height:34px;font-size:14px}\n.bq-audio-ui .av.xs{width:28px;height:28px;font-size:12px}\n.bq-audio-ui .av .badge{position:absolute;right:-4px;bottom:-3px;width:23px;height:23px;border-radius:50%;background:var(--side);color:var(--head);border:1px solid var(--border);display:grid;place-items:center;font-size:13px;z-index:2}\n.bq-audio-ui .av .badge svg{width:13px;height:13px}\n.bq-audio-ui .av.speaking:before,.bq-audio-ui .av.speaking:after{content:\"\";position:absolute;inset:-5px;border:3px solid #38bdf8;border-radius:50%;pointer-events:none}\n.bq-audio-ui .av.speaking:after{inset:-9px;border-width:2px;opacity:.4;animation:glow 1.6s ease-in-out infinite}\n[data-theme=\"light\"] .bq-audio-ui .av.speaking:before,[data-theme=\"light\"] .bq-audio-ui .av.speaking:after{border-color:#0369a1}\n.bq-audio-ui .person .pname{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:700;color:var(--head);margin-top:5px}\n.bq-audio-ui .person .prole{font-size:12px;color:var(--muted);line-height:1.1;white-space:nowrap}\n.bq-audio-ui .person.talking .prole{color:var(--blue);font-weight:700}\n.bq-audio-ui .listeners{flex:none;display:flex;flex-direction:column;gap:8px;padding:0 4px}\n.bq-audio-ui .listenerrow{display:flex;align-items:center;justify-content:space-between;gap:4px}\n.bq-audio-ui .listenerrow .person{width:auto;flex:1}\n.bq-audio-ui .listenerrow .pname{margin-top:3px;font-size:12px;font-weight:600}\n.bq-audio-ui .waving .badge{animation:wave .9s ease-in-out 2;transform-origin:70% 70%}\n.bq-audio-ui .statusline{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:12px;background:var(--card);font-size:13px;line-height:1.35;flex:none;min-height:44px}\n.bq-audio-ui .statusline.info{background:var(--bluebg)}\n.bq-audio-ui .roomfoot{flex:none;border-top:1px solid var(--line);background:var(--side);padding:10px 12px;display:flex;flex-direction:column;gap:6px}\n.bq-audio-ui .controls{display:flex;gap:8px;align-items:stretch}\n.bq-audio-ui .controls>.main{flex:1}\n.bq-audio-ui .controls .secondary{flex-direction:column;gap:2px;min-width:64px;padding:5px 6px;font-size:12px}\n.bq-audio-ui .handbtn{min-height:56px;font-size:17px;border-radius:16px}\n.bq-audio-ui .handbtn svg{width:26px;height:26px}\n.bq-audio-ui .micnote{text-align:center;font-size:12px;color:var(--muted)}\n.bq-audio-ui .leave{font-weight:800}\n.bq-audio-ui .scrim{position:absolute;inset:0;background:rgba(2,6,23,.68);z-index:20;display:flex;align-items:flex-end}\n.bq-audio-ui .sheet{width:100%;max-height:94%;overflow:auto;background:var(--side);border-top:1px solid var(--border);border-radius:20px 20px 0 0;padding:8px 12px 12px;display:flex;flex-direction:column;gap:8px;box-shadow:0 -12px 40px rgba(0,0,0,.35)}\n.bq-audio-ui .sheet:before{content:\"\";display:block;width:40px;height:4px;border-radius:2px;background:var(--border);margin:0 auto 0;flex:none}\n.bq-audio-ui .sheet h2{font-size:19px}\n.bq-audio-ui .sheet .personline{display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--line);min-height:52px}\n.bq-audio-ui .sheet .personline:last-child{border-bottom:0}\n.bq-audio-ui .lineb{font-size:14px;font-weight:700;color:var(--head);display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.bq-audio-ui .lines{font-size:12px;color:var(--muted);display:block;margin-top:2px}\n.bq-audio-ui .sep{height:1px;background:var(--line);margin:4px 0;flex:none}\n.bq-audio-ui .centerstate{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:14px;padding:24px 20px;min-height:0}\n.bq-audio-ui .centerstate h2{font-size:23px;max-width:420px}\n.bq-audio-ui .centerstate p{font-size:15px;line-height:1.5;color:var(--text);max-width:420px}\n.bq-audio-ui .centerstate .actions{width:100%;max-width:360px;display:flex;flex-direction:column;gap:8px;margin-top:4px}\n.bq-audio-ui .heroicon{width:84px;height:84px;border-radius:28px;background:var(--bluebg);color:var(--blue);display:grid;place-items:center;flex:none}\n.bq-audio-ui .heroicon svg{width:40px;height:40px}\n.bq-audio-ui .heroicon img{width:76px;height:76px}\n.bq-audio-ui .skeleton{width:100%;max-width:380px;border-radius:14px;background:var(--card);border:1px solid var(--line);height:64px}\n.bq-audio-ui .retryzone{min-height:100px;width:100%;max-width:360px;display:flex;flex-direction:column;gap:8px;align-items:center;justify-content:center}\n.bq-audio-ui .field{display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:700;color:var(--head)}\n.bq-audio-ui textarea.input{height:72px;padding:10px 12px;resize:none}\n.bq-audio-ui .emojis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}\n.bq-audio-ui .emojis button{height:58px;border-radius:16px;border:1px solid var(--border);background:var(--card);font-size:28px}\n.bq-audio-ui .emojis button.selected{border:2px solid var(--blue);background:var(--bluebg)}\n.bq-audio-ui .floating{position:absolute;inset:100px 0 100px;pointer-events:none;z-index:8;overflow:hidden}\n.bq-audio-ui .floating span{position:absolute;font-size:32px;line-height:1;filter:drop-shadow(0 3px 3px rgba(0,0,0,.18));animation:float 3s ease-out forwards}\n.bq-audio-ui .reasons{display:grid;grid-template-columns:1fr 1fr;gap:6px}\n.bq-audio-ui .reasons button{min-height:44px;padding:5px 8px;border:1px solid var(--border);border-radius:10px;background:var(--bg);font-size:13px;text-align:left}\n.bq-audio-ui .reasons button[aria-pressed=true]{border:2px solid var(--blue);background:var(--bluebg);font-weight:700}\n.bq-audio-ui .chips{display:flex;flex-wrap:wrap;gap:6px}\n.bq-audio-ui .chip{min-height:44px;padding:6px 12px;border-radius:22px;border:1px solid var(--border);background:var(--card);font-size:13px}\n.bq-audio-ui .chip.selected{border:2px solid var(--blue);background:var(--bluebg);font-weight:700}\n.bq-audio-ui .nacho{display:flex;align-items:center;gap:9px;padding:6px 8px;margin:0 4px;border-top:1px solid var(--line);font-size:12px;line-height:1.35;flex:none}\n.bq-audio-ui .nacho img{width:40px;height:40px;border-radius:50%;background:#fef3c7;flex:none}\n.bq-audio-ui .captions{height:68px;flex:none;padding:8px 12px;border-radius:12px;background:var(--bluebg);font-size:14px;line-height:1.35}\n.bq-audio-ui .captions.empty{background:transparent}\n.bq-audio-ui .captions b{color:var(--blue);font-size:12px;display:block;margin-bottom:2px}\n.bq-audio-ui .phase{align-self:flex-start}\n.bq-audio-ui .notice{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:10px;font-size:14px;line-height:1.4;color:var(--text)}\n.bq-audio-ui .notice li:before{content:\"•\";color:var(--blue);margin-right:8px}\n@keyframes glow{0%,100%{opacity:.15;transform:scale(.92)}50%{opacity:.65;transform:scale(1.06)}}\n@keyframes float{0%{opacity:0;transform:translateY(40px) scale(.7)}15%{opacity:1;transform:translateY(20px) scale(1.1)}75%{opacity:1}100%{opacity:0;transform:translateY(-90px) scale(1)}}\n@keyframes wave{0%,100%{transform:rotate(0)}25%{transform:rotate(-18deg)}75%{transform:rotate(18deg)}}\n.bq-audio-ui .spin{animation:spin 1s linear infinite}\n@media(prefers-reduced-motion:reduce){.bq-audio-ui *:before,.bq-audio-ui *:after{animation:none!important;transition:none!important;scroll-behavior:auto!important}\n.bq-audio-ui .btn:active{transform:none}\n}\n@media(max-width:370px){.bq-audio-ui .channel{padding-left:8px;padding-right:8px;gap:5px}\n.bq-audio-ui .livepill{padding-left:7px;padding-right:7px;gap:4px}\n.bq-audio-ui .entryactions{gap:6px}\n.bq-audio-ui .entryactions .btn{font-size:13px}\n.bq-audio-ui .av{width:48px;height:48px;font-size:19px}\n.bq-audio-ui .av.sm{width:32px;height:32px;font-size:13px}\n.bq-audio-ui .av.xs{width:26px;height:26px;font-size:12px}\n.bq-audio-ui .people{gap:8px 2px}\n.bq-audio-ui .stage{padding-top:9px;padding-bottom:8px;gap:8px}\n.bq-audio-ui .scroll{padding:9px 10px;gap:8px}\n.bq-audio-ui .roomhead h1{font-size:18px}\n.bq-audio-ui .controls .secondary{min-width:58px}\n}\n@media(min-width:901px){.bq-audio-ui .split{display:flex;flex:1;min-height:0}\n.bq-audio-ui .maincol{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;position:relative}\n#chatOverlay.bq-audio-expanded .bq-audio-ui .stage{padding:18px 16px}\n#chatOverlay.bq-audio-expanded .bq-audio-ui .av:not(.sm):not(.xs){width:68px;height:68px;font-size:26px}\n#chatOverlay.bq-audio-expanded .bq-audio-ui .people{grid-template-columns:repeat(4,minmax(0,1fr))}\n#chatOverlay.bq-audio-expanded .bq-audio-ui .scroll{padding:18px 20px;gap:14px}\n#chatOverlay.bq-audio-expanded .bq-audio-ui .roomhead{padding:12px 20px}\n#chatOverlay.bq-audio-expanded .bq-audio-ui .roomhead h1{font-size:26px}\n#chatOverlay.bq-audio-expanded .bq-audio-ui .roomfoot{padding:14px 20px}\n.bq-audio-ui .scrim{align-items:center;justify-content:center}\n.bq-audio-ui .sheet{width:min(520px,calc(100% - 40px));max-height:92%;border:1px solid var(--border);border-radius:20px;padding:18px}\n.bq-audio-ui .sheet:before{display:none}\n}\n@media(max-width:900px){.bq-audio-ui .split,.bq-audio-ui .maincol{display:flex;flex-direction:column;flex:1;min-height:0}\n}\n.bq-audio-ui .roomfoot .main>.btn{width:100%}\n@media(min-width:901px){}\n\n.bq-audio-ui{--side:var(--bg-side,#0f172a);--card:var(--bg,#020617);--card2:var(--secondary,#1e293b);--head:var(--heading,#fff);--muted:var(--text-dim,#94a3b8);--blue:#7dd3fc;--bluebg:#102d4b;--danger:#fda4af;--dangerline:#9f4456;--focus:#7dd3fc;font-family:var(--display-font,\"Segoe UI\",system-ui,sans-serif);color:var(--text,#e2e8f0);font-size:14px;line-height:1.4;box-sizing:border-box}\n[data-theme=\"light\"] .bq-audio-ui{--card:#f1f5f9;--blue:#075985;--bluebg:#e0f2fe;--danger:#b91c1c;--dangerline:#dc7680;--focus:#1d4ed8}\n.bq-audio-ui,.bq-audio-ui *{box-sizing:border-box}\n.bq-audio-ui :focus-visible{outline:3px solid var(--focus,#7dd3fc);outline-offset:2px}\n#bqAudioRoomPanel{position:fixed;left:0;right:0;bottom:calc(var(--bnav-h,0px) + env(safe-area-inset-bottom,0px));z-index:250002;display:flex;flex-direction:column;max-height:85vh;max-height:85dvh;background:var(--bg,#020617);border-top:2px solid #f7931a;border-radius:16px 16px 0 0;overflow:hidden;overflow-wrap:anywhere}\n#chatOverlay>#bqAudioRoomPanel{position:absolute;top:46px;bottom:0;left:0;right:0;max-height:none;border:0;border-radius:0}\n.bq-audio-ui .roomhead h2{font-size:20px;overflow-wrap:anywhere;margin:0}\n@media(min-width:901px){#chatOverlay.bq-audio-expanded{max-width:min(1000px,calc(100vw - 32px))}#chatOverlay.bq-audio-expanded>#bqAudioRoomPanel{right:auto;width:64%;border-right:1px solid var(--border,#1e293b)}#chatOverlay.bq-audio-expanded>#chatOverlayBody{margin-left:64%}#bqAudioRoomPanel.bqac-floating{left:auto;right:16px;bottom:16px;width:400px;max-height:calc(100dvh - 32px);border-radius:16px}}\n.bq-audio-ui .roomfoot{position:sticky;bottom:-12px;margin:auto -12px -12px;z-index:5}\n.bq-audio-ui .actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}\n.bq-audio-ui .peoplelist{display:flex;flex-direction:column;gap:10px}\n.bq-audio-ui .roomcard>h2{font-size:17px}\n.bq-audio-ui .roomcard h3{margin:0;font-size:15px}\n.bq-audio-ui .stage h3{margin:0}\n.bq-audio-ui button:disabled{opacity:.55;cursor:default}\n.bq-audio-ui .btn{font-family:inherit;cursor:pointer;white-space:normal}\n.bq-audio-ui .personline{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid var(--border,#1e293b)}\n.bq-audio-ui .personline .lineb{white-space:normal}\n.bq-audio-ui .av{margin:4px}\n.bq-audio-ui .av.speaking:after{transform:scale(var(--level,1))}\n.bq-audio-ui .av.offscreen:before,.bq-audio-ui .av.offscreen:after{animation:none!important;opacity:0}\n.bq-audio-ui .chip{font-family:inherit;color:var(--text);display:inline-flex;align-items:center}\nhtml.bqac-hidden .bq-audio-ui *,html.bqac-hidden .bq-audio-ui *:before,html.bqac-hidden .bq-audio-ui *:after{animation:none!important}\n.bq-audio-ui .floating span{filter:none}\n.bq-audio-ui .floating span.static{animation:none;opacity:1}\n#bqAudioMiniBar.bqac-floating{position:fixed;z-index:250001;left:10px;right:10px;margin:0;bottom:calc(var(--bnav-h,0px) + env(safe-area-inset-bottom,0px) + 68px)}\n#bqAudioMiniBar.bqac-docked{margin:6px 8px}\n#bqAudioMiniBar .btn{min-width:44px;min-height:44px}\n#bqAudioMiniBar .miniopen{color:var(--text);font-family:inherit;cursor:pointer}\n@media(min-width:901px){#bqAudioMiniBar.bqac-floating{left:auto;right:16px;width:400px;bottom:16px}}\n#bqAudioAnnouncer{position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}\n.bq-audio-ui [hidden]{display:none!important}\n@media(prefers-reduced-motion:reduce){.bq-audio-ui,.bq-audio-ui *,.bq-audio-ui *:before,.bq-audio-ui *:after{animation:none!important;transition:none!important}}\n";

    function $(id) { return document.getElementById(id); }
    function el(tag, attrs, text, children) {
        var e = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) {
            if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) e.setAttribute(k, String(attrs[k]));
        });
        if (text != null) e.textContent = String(text);
        (children || []).forEach(function (c) { if (c) e.appendChild(c); });
        return e;
    }
    function add(parent) {
        for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
        return parent;
    }
    function button(text, key, action, cls) {
        var b = el('button', { type: 'button', 'data-bqac': key, 'class': 'btn' + (cls ? ' ' + cls : '') }, text);
        b.addEventListener('click', action);
        return b;
    }
    function p(text, cls) { return el('p', { 'class': cls || '' }, text); }
    function card(cls) { return el('div', { 'class': 'roomcard' + (cls ? ' ' + cls : '') }); }
    function actions() {
        var a = el('div', { 'class': 'actions' });
        for (var i = 0; i < arguments.length; i++) if (arguments[i]) a.appendChild(arguments[i]);
        return a;
    }
    function me() { return window.firebase && firebase.auth().currentUser && firebase.auth().currentUser.uid; }
    function reason(e) { return (e && e.details && e.details.reason) || ''; }
    function textOf(e) { return (e && e.message) || 'Something went wrong. Try again.'; }
    function allowed() { return entry.visible(entry.status()); }
    function canJoin() { var s = entry.status(); return !!(s && s.enabled && s.eligible); }
    function premiumOnly() { var s = entry.status(); return !!(s && s.enabled && !s.eligible && s.reason === 'premium_required'); }
    function chatOpen() {
        var o = $('chatOverlay');
        return !!(o && window._chatOverlayOpen && o.classList.contains('chat-panel-open'));
    }
    function announce(text) {
        if (!live) {
            live = el('div', { id: 'bqAudioAnnouncer', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
            document.body.appendChild(live);
        }
        live.textContent = text;
    }
    function remember(key, value) {
        try {
            if (value === undefined) return window.localStorage.getItem(key);
            window.localStorage.setItem(key, value);
        } catch (e) {}
        return null;
    }
    function reduced() {
        return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
    function ensureCss() {
        if ($('bqAudioChatCss')) return;
        var st = el('style', { id: 'bqAudioChatCss' }, CSS);
        document.head.appendChild(st);
    }
    function clearSlow() { clearTimeout(slowTimer); slowTimer = null; slow = false; }
    function armSlow() {
        clearSlow();
        slowTimer = setTimeout(function () {
            slowTimer = null;
            if (conn === 'joining' || conn === 'connecting' || conn === 'reconnecting' || checking) {
                slow = true;
                render();
            }
        }, 8000);
    }
    function present() {
        return Object.keys(state.parts || {}).map(function (k) { return state.parts[k]; })
            .filter(function (x) { return x && x.present && !x.removed; });
    }
    function isStage(x) { return x.role === 'host' || x.role === 'cohost' || x.role === 'speaker'; }
    function stage() {
        var order = { host: 0, cohost: 1, speaker: 2 };
        var list = present().filter(isStage).sort(function (a, b) { return order[a.role] - order[b.role]; });
        var cap = visibleSpeakerCap();
        if (list.length > cap) {
            var shown = list.slice(0, cap), self = me();
            var mine = list.filter(function (x) { return x.uid === self; })[0];
            if (mine && shown.indexOf(mine) === -1) shown[cap - 1] = mine;
            return shown;
        }
        return list;
    }
    function nameOf(x) { return x ? (x.uid === me() ? 'You' : (x.username || 'Player')) : 'Player'; }

    function avatar(x, size) {
        var name = (x && x.username) || 'Player';
        var hash = 0;
        for (var i = 0; i < name.length; i++) hash = (hash + name.charCodeAt(i)) % 6;
        var a = el('span', { 'class': 'av c' + (hash + 1) + (size ? ' ' + size : ''), 'data-avatar': x ? x.uid : '', 'aria-hidden': 'true' });
        a.appendChild(el('span', {}, Array.from(name)[0].toUpperCase()));
        if (x && (x.mutedByMod || (x.uid === me() && isStage(x) && !state.micOn))) a.appendChild(el('span', { 'class': 'badge' }, '🔇'));
        else if (x && x.handRaised) a.appendChild(el('span', { 'class': 'badge waving' }, '✋'));
        return a;
    }

    function openPremium() {
        expanded = false;
        placement();
        if (chatOpen() && typeof window.toggleChatOverlay === 'function') window.toggleChatOverlay();
        if (typeof window.bqOpenPremium === 'function') window.bqOpenPremium({ source: 'audio-rooms' });
        else if (typeof window.go === 'function') window.go('premium');
    }
    function upsell() {
        var c = card('info');
        add(c, el('h3', {}, 'Keep the conversation going with Premium'),
            p('Live audio rooms are now part of Premium. Text chat is still here and free.'),
            actions(button('See Premium', 'premium', openPremium, 'primary'),
                button('Back to chat', 'upsell-back', closeView)));
        return c;
    }
    function joinLabel() {
        var s = entry.status();
        return s && s.premiumRequired === false ? 'Free until Jan 3' : 'Join and listen';
    }

    function openLive(directRoom, start) {
        if (!allowed()) return;
        lastFocus = document.activeElement;
        expanded = true;
        if (state.roomId || core.isJoining()) {
            view = state.roomId ? 'room' : 'joining';
            render(); focusPanel(); return;
        }
        view = 'list'; message = null; subview = null;
        render(); focusPanel();
        loadList(directRoom, start);
    }
    function beginCreate() {
        if (!canJoin()) return;
        view = 'create'; message = null;
        var ch = entry.channelInfo();
        createDraft = ch ? ch + ' hangout' : 'Bitcoin chat break';
        createTopic = '';
        render();
        var input = panel && panel.querySelector('[name="title"]');
        if (input) input.focus();
    }
    function loadList(directRoom, start) {
        var n = ++loadSeq;
        checking = true; listError = false;
        armSlow(); render();
        return entry.refresh(true).then(function (s) {
            if (n !== loadSeq) return;
            if (!s) { checking = false; clearSlow(); listError = true; render(); return; }
            if (!entry.visible(s)) { clearAll(); return; }
            if (!s.eligible) {
                checking = false; clearSlow(); rooms = [];
                if (view === 'notice' && message && message.kind === 'premium') message = null;
                view = 'list';
                render(); return;
            }
            return core.call('audioRoomList').then(function (r) {
                if (n !== loadSeq) return;
                rooms = (r && r.rooms) || [];
                checking = false; clearSlow();
                entry.setRooms(rooms);
                if (start) { beginCreate(); return; }
                if (directRoom) {
                    var found = rooms.filter(function (x) { return x.roomId === directRoom; })[0];
                    if (found) { join(found); return; }
                    message = { text: 'This room has ended. Pick another live room.', inline: true };
                }
                if (view !== 'create') render();
            });
        }).catch(function (e) {
            if (n !== loadSeq) return;
            checking = false; clearSlow(); listError = true;
            if (reason(e) === 'premium_required') { entry.refresh(true); }
            render();
        });
    }

    function join(r, isRetry) {
        if (!r || !r.roomId || core.isJoining()) return;
        if (!canJoin()) { render(); return; }
        if (state.roomId && !isRetry) { expanded = true; view = 'room'; render(); return; }
        room = r; roomId = r.roomId;
        message = null; subview = null; micState = '';
        view = isRetry ? 'room' : 'joining';
        expanded = true;
        conn = isRetry ? 'reconnecting' : 'joining';
        armSlow();
        render();
        coreJoin(r.roomId);
    }
    var hostStartJoin = null;
    function coreJoin(id) {
        if (hostStartJoin && hostStartJoin === id) {
            hostStartJoin = null;
            return window.bqAudioRooms.ui.joinHostStart(id);
        }
        return window.bqAudioRooms.join(id);
    }

    function retry() {
        if (core.isJoining()) return;
        if (!roomId) { loadList(); return; }
        if (!canJoin()) { loadList(); return; }
        var r = Object.assign({}, room, { roomId: roomId });
        retrying = true;
        if (state.roomId) core.close();
        retrying = false;
        join(r, true);
    }

    function cancelJoining() {
        // Canceling an initial host join would end the newly created room.
        core.cancelJoin();
        clearSlow();
        conn = 'idle';
        if (state.roomId) core.leave();
        view = 'list';
        message = { text: 'Joining canceled. You’re back in chat whenever you like.' };
        render();
    }

    function requestLeave() {
        if (!state.roomId) {
            if (core.isJoining()) cancelJoining();
            else closeView();
            return;
        }
        if (state.role === 'host') {
            subview = { kind: 'confirm', title: 'Leave and end this room?',
                text: 'You’re the host. Leaving ends the room for everyone.',
                yes: 'End room', action: function () { subview = null; core.leave(); } };
            expanded = true; view = 'room'; render();
            return;
        }
        core.leave();
    }
    function minimize() {
        if (state.roomId || core.isJoining()) {
            expanded = false;
            placement();
            updateMini(true);
        } else closeView();
        if (lastFocus && lastFocus.isConnected && lastFocus.focus) {
            try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
        }
    }
    function closeView() {
        if (state.roomId || core.isJoining()) { minimize(); return; }
        view = 'closed'; expanded = false; subview = null; message = null;
        clearSlow();
        if (panel) { panel.remove(); panel = null; }
        if (mini) { mini.remove(); mini = null; }
        loadSeq++; checking = false;
    }
    function backToList() {
        message = null; subview = null;
        view = 'list'; expanded = true;
        loadList();
    }

    function placement() {
        ensureCss();
        var overlay = $('chatOverlay');
        var inChat = chatOpen();
        if (expanded && view !== 'closed') {
            if (!panel) {
                panel = el('div', { id: 'bqAudioRoomPanel', 'class': 'bq-audio-ui', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'Live audio rooms', tabindex: '-1' });
            }
            var target = inChat ? overlay : document.body;
            if (panel.parentNode !== target) target.appendChild(panel);
            panel.classList.toggle('bqac-floating', !inChat);
        } else if (panel) {
            panel.remove();
            panel = null;
        }
        if (overlay) overlay.classList.toggle('bq-audio-expanded', !!(panel && panel.parentNode === overlay));
        if (mini) placeMini();
        syncAnimationVisibility();
    }
    function focusPanel() {
        if (panel && panel.focus) { try { panel.focus({ preventScroll: true }); } catch (e) {} }
    }

    function showMessage(m) {
        clearSlow();
        message = m;
        view = 'notice';
        expanded = true;
        subview = null;
        render();
        announce(m.title || m.text);
    }

    function handleError(e, context) {
        var why = reason(e);
        if (why === 'disabled') { entry.setStatus({ enabled: false, eligible: false, reason: 'disabled' }); return; }
        if (why === 'premium_required') {
            var cleanup = state.roomId;
            if (cleanup) {
                // The server rechecks Premium on signaling and heartbeats.
                retrying = true; core.close(); retrying = false;
            }
            entry.setStatus(Object.assign({}, entry.status(), { eligible: false, reason: 'premium_required', premiumRequired: true }));
            view = 'list'; expanded = true; checking = false; clearSlow(); conn = 'idle';
            rooms = []; render();
            entry.refresh(true);
            return;
        }
        if (why === 'kids' || why === 'under18' || why === 'unknown_age' || why === 'banned' || why === 'locked') {
            entry.setStatus({ enabled: true, eligible: false, reason: why });
            clearAll(); return;
        }
        if (context === 'heartbeat') {
            if (why === 'ended') { terminal({ title: 'This room has ended', text: 'Thanks for hanging out. Head back to chat or find another room.' }); return; }
            if (why === 'removed' || why === 'not_in_room') {
                terminal({ title: 'You’re no longer in this room', text: textOf(e) }); return;
            }
            if (state.roomId) {
                conn = 'reconnecting';
                if (!slowTimer) armSlow();
                render();
            }
            return;
        }
        if (why === 'room_cap') {
            showMessage({ kind: 'cap', title: 'Rooms are full right now', text: 'All the live audio rooms are taken. Try again soon, or join a room that’s already live.', titleDraft: true });
        } else if (why === 'room_full') {
            showMessage({ kind: 'full', title: 'This room is full', text: 'Lots of people are here already. Try another room, or check back in a minute.' });
        } else if (why === 'ended') {
            showMessage({ kind: 'ended', title: 'This room has ended', text: 'The conversation wrapped up. See what else is live.' });
        } else if (why === 'removed') {
            showMessage({ kind: 'removed', title: 'You were removed from this room', text: 'You can’t rejoin this room. You can still report it.', report: roomId });
        } else if (context === 'create') {
            view = 'create'; expanded = true; message = { text: textOf(e), inline: true }; render();
        } else if (state.roomId) {
            conn = 'reconnecting';
            if (!slowTimer && !slow) armSlow();
            view = 'room'; render();
        } else {
            var unavailable = why === 'sfu_error' || why === 'sfu_not_configured';
            showMessage({ kind: 'error', title: 'Couldn’t join the room',
                text: unavailable ? 'Audio rooms aren’t available right now. You can keep chatting and try again.' : textOf(e),
                retry: why !== 'join_rate' });
        }
    }
    function terminal(m) {
        // Save the message before cleanup; closing preserves notice views.
        clearSlow();
        message = m;
        view = 'notice';
        conn = 'ended';
        retrying = true;
        core.close();
        retrying = false;
        expanded = true;
        render();
        announce(m.title);
    }

    function submitCreate(form) {
        if (creating || !canJoin()) return;
        var input = form.querySelector('[name="title"]');
        var topic = form.querySelector('[name="topic"]');
        createDraft = input ? input.value.trim() : createDraft.trim();
        createTopic = topic ? topic.value : '';
        if (createDraft.length < 3 || createDraft.length > 80) {
            message = { text: 'Give the room a name with 3 to 80 characters.', inline: true };
            render(); return;
        }
        creating = true; message = null;
        var data = { title: createDraft };
        if (createTopic) data.topic = createTopic;
        view = 'joining'; expanded = true; conn = 'joining'; room = { title: createDraft };
        armSlow(); render();
        var uid = me();
        clearSlow();
        core.agree('start').then(function (ok) {
            if (uid !== me()) return null;
            if (!ok) {
                creating = false;
                view = 'create'; conn = 'idle';
                render();
                return null;
            }
            armSlow();
            return core.call('audioRoomCreate', data);
        }).then(function (r) {
            if (!r) return;
            creating = false;
            if (uid !== me()) return;
            clearSlow();
            createDraft = '';
            hostRooms[r.roomId] = true;
            hostStartJoin = r.roomId;
            join({ roomId: r.roomId, title: data.title });
            hostStartJoin = null;
        }).catch(function (e) {
            creating = false;
            clearSlow();
            conn = 'idle';
            if (uid === me()) handleError(e, 'create');
        });
    }

    function talk() {
        if (!state.roomId) return;
        if (!core.canSpeak()) { raise(); return; }
        var mine = state.parts[me()] || {};
        if (mine.mutedByMod) {
            micState = 'moderated'; expanded = true; view = 'room'; render(); return;
        }
        if (state.mic) { core.toggleMic(); micState = ''; render(); return; }
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            micState = 'unsupported';
        } else {
            micState = 'explain';
        }
        expanded = true; view = 'room'; subview = null;
        render();
    }
    function allowMic() {
        if (!state.roomId || !core.canSpeak()) return;
        micState = 'asking';
        // Call directly from the tap so the browser sees a user gesture.
        var result = core.toggleMic();
        render();
        Promise.resolve(result).then(function () {
            if (micState === 'asking') micState = '';
            render();
        });
    }
    function raise() {
        if (!state.roomId || state.role !== 'listener' || handBusy) return;
        var mine = state.parts[me()] || {};
        var raised = !mine.handRaised;
        var id = state.roomId;
        handBusy = true;
        core.call('audioRoomRaiseHand', { roomId: id, raised: raised }).then(function () {
            announce(raised ? 'Your hand is raised. The host can invite you to speak.' : 'Your hand is lowered.');
        }).catch(function (e) { inlineError(e); }).then(function () { handBusy = false; });
    }
    function inlineError(e) {
        if (reason(e) === 'premium_required' || reason(e) === 'disabled') { handleError(e); return; }
        message = { text: textOf(e), inline: true };
        render();
        announce(message.text);
    }
    function react(emoji) {
        if (!state.roomId) return;
        core.call('audioRoomReact', { roomId: state.roomId, emoji: emoji }).catch(inlineError);
    }

    function confirmBox(title, text, yes, action) {
        subview = { kind: 'confirm', title: title, text: text, yes: yes, action: action };
        render();
    }

    function renderList(body) {
        if (checking) {
            add(body, p('Checking which rooms are live… You can keep chatting.', 'muted small'));
            if (slow) add(body, card('info'));
            if (slow) add(body.lastChild, p('This is taking longer than usual.'), actions(
                button('Retry', 'list-retry', function () { loadList(); }, 'primary'),
                button('Back to chat', 'slow-back', closeView)));
            if (message && message.inline) add(body, p(message.text));
            return;
        }
        if (premiumOnly()) { add(body, upsell()); return; }
        if (!canJoin()) {
            add(body, p("Couldn't check live audio right now."), actions(
                button('Retry', 'list-retry', function () { loadList(); }, 'primary'),
                button('Back to chat', 'back', closeView)));
            return;
        }
        if (message) add(body, add(card(message.inline ? 'info' : ''), p(message.text)));
        var s = entry.status();
        if (s.premiumRequired === false) add(body, p('Drop in and listen. Say hi when you’re ready.'), p('Free for everyone 18+ until Jan 3, 12:00 AM ET. Then audio rooms are part of Premium.', 'muted small'), p('You join with your mic off.', 'muted small'));
        else add(body, p('You join as a listener. Your mic stays off until you choose to talk.', 'muted small'));
        add(body, button('Start a room', 'start', beginCreate, 'primary full'));
        if (listError) {
            add(body, add(card('info'), p("Couldn't load the live rooms."),
                button('Retry', 'list-retry', function () { loadList(); }, 'primary')));
            return;
        }
        if (!rooms.length) {
            add(body, add(card(), el('h3', {}, 'It’s quiet right now'),
                p('No rooms are live. Start one and invite the chat to drop in.')));
        }
        rooms.forEach(function (r) {
            var c = card();
            add(c, el('div', {}, null, [el('span', { 'class': 'tag' }, 'Live')]));
            add(c, el('h2', { 'class': 'notranslate', translate: 'no' }, r.title || 'Audio room'));
            var meta = (r.hostName ? 'Hosted by ' + r.hostName + ' · ' : '') +
                (r.participantCount || 0) + ' here';
            if (r.topic) meta += ' · ' + r.topic;
            var b = button(joinLabel(), 'join-' + r.roomId, function () { join(r); }, 'primary full');
            b.setAttribute('aria-label', joinLabel() + ': ' + (r.title || 'Audio room'));
            add(c, el('p', { 'class': 'muted small notranslate', translate: 'no' }, meta), b);
            if (s.premiumRequired === false) add(c, p('Tap to listen in.', 'muted small'));
            add(body, c);
        });
        add(body, actions(button('Refresh rooms', 'refresh', function () { message = null; loadList(); }),
            button('Back to chat', 'back', closeView)));
    }

    function renderCreate(body) {
        if (premiumOnly()) { add(body, upsell()); return; }
        var form = el('form', { 'class': 'roomcard', novalidate: 'novalidate' });
        var input = el('input', { 'class': 'input', id: 'bqAudioCreateTitle', name: 'title', type: 'text', minlength: '3', maxlength: '80', required: 'required', autocomplete: 'off', placeholder: 'What’s the conversation?' });
        input.value = createDraft;
        input.addEventListener('input', function () { createDraft = input.value; });
        add(form, add(el('label', { 'class': 'field', for: 'bqAudioCreateTitle' }, 'Room name'), input));
        var ch = entry.channelInfo();
        var ideas = ch ? [ch + ' hangout', 'Ask me about Bitcoin'] : ['Bitcoin chat break', 'Ask me about Bitcoin', 'Show what you learned'];
        var chips = el('div', { 'class': 'chips' });
        ideas.forEach(function (idea, i) {
            chips.appendChild(button(idea, 'idea-' + i, function () { input.value = idea; createDraft = idea; input.focus(); }));
        });
        add(form, chips);
        var topics = (entry.status() || {}).topics || [];
        if (topics.length) {
            var select = el('select', { id: 'bqAudioCreateTopic', name: 'topic' });
            select.appendChild(el('option', { value: '' }, 'No topic'));
            topics.forEach(function (t) {
                var o = el('option', { value: t }, t); if (t === createTopic) o.selected = true; select.appendChild(o);
            });
            select.addEventListener('change', function () { createTopic = select.value; });
            add(form, add(el('label', { for: 'bqAudioCreateTopic' }, 'Topic (optional)'), select));
        }
        add(form, p('No links or contact details. Every live room is open to adult players, including rooms named after a faction.', 'muted small'));
        if (message && message.text) add(form, el('p', { role: 'alert' }, message.text));
        var s = entry.status() || {};
        var go = el('button', { type: 'submit', 'class': 'btn primary', 'data-bqac': 'go-live' },
            s.premiumRequired === false ? 'Go live · free until Jan 3' : 'Go live');
        add(form, actions(go, button('Back', 'create-back', function () { message = null; view = 'list'; render(); })));
        add(form, p('Your mic stays off until you tap Talk. If your tab is hidden for 2 minutes, the room passes to another player. You can end the room for everyone from Room options or by leaving.', 'muted small'));
        form.addEventListener('submit', function (e) { e.preventDefault(); submitCreate(form); });
        add(body, form);
    }

    function connectionCard() {
        if (conn !== 'reconnecting' && conn !== 'connecting' && !(conn === 'joining')) return null;
        var c = card(conn === 'reconnecting' || slow ? 'info' : '');
        c.setAttribute('role', 'status');
        var text = conn === 'reconnecting' ? 'Reconnecting to the room…' :
            conn === 'connecting' ? 'Connecting audio…' : 'Joining as a listener…';
        if (slow) text = conn === 'reconnecting'
            ? 'Still trying to reconnect. Check your connection, then tap Retry.'
            : 'Audio is taking longer than usual. You can retry or go back to chat.';
        add(c, p(text));
        if (slow || conn === 'reconnecting') {
            if (!core.isJoining()) c.appendChild(button('Retry', 'retry', retry, 'primary'));
            else if (slow && roomId) {
                add(c, button('Retry', 'retry-pending', function () {
                    // Host cancellation would end the host's room, so wait for it.
                    if (hostRooms[roomId]) { announce('Still connecting you to your new room.'); return; }
                    queuedRetry = { uid: me(), room: Object.assign({}, room, { roomId: roomId }) };
                    core.cancelJoin();
                }));
            }
        }
        return c;
    }

    function renderMic(body) {
        if (!micState) return;
        if (state.micOn && micState !== 'moderated') return;
        var c = card('info');
        var listen = button('Keep listening', 'keep-listening', function () { micState = ''; render(); });
        if (micState === 'explain') {
            add(c, el('h3', {}, 'Ready to talk?'),
                p('Your browser will ask to use your microphone. People in this room will hear you, and you can mute yourself anytime. This room isn’t recorded.'),
                actions(button('Continue to microphone', 'mic-continue', allowMic, 'primary'), listen));
        } else if (micState === 'asking') {
            add(c, p('Choose Allow in your browser to turn on your microphone.'));
        } else if (micState === 'denied') {
            add(c, el('h3', {}, 'Your microphone is blocked'),
                p('You can still listen and send reactions. To talk, open this site’s settings from the icon next to the web address, set Microphone to Allow, then tap Try again. If that doesn’t work, check your phone or computer’s microphone settings.'),
                actions(button('Try again', 'mic-retry', function () { micState = 'explain'; render(); }, 'primary'), listen));
        } else if (micState === 'missing') {
            add(c, el('h3', {}, 'No microphone found'),
                p('Connect a microphone or close another app that’s using it, then try again. You can keep listening.'),
                actions(button('Try again', 'mic-retry', function () { micState = 'explain'; render(); }, 'primary'), listen));
        } else if (micState === 'unsupported') {
            add(c, el('h3', {}, 'This browser can’t use a microphone'),
                p('You can keep listening here. To talk, open Bitcoin Quest in a browser that supports microphones.'), listen);
        } else if (micState === 'moderated') {
            add(c, el('h3', {}, 'A host muted your microphone'),
                p('You can keep listening. Wait for the host to let you speak again.'), listen);
        } else if (micState === 'error') {
            add(c, el('h3', {}, 'Your microphone didn’t connect'),
                p('You’re still in the room. Try turning on your microphone again.'),
                actions(button('Try again', 'mic-retry', function () { micState = 'explain'; render(); }, 'primary'), listen));
        }
        add(body, c);
    }

    function openReport(kind, target) {
        subview = { kind: 'report', reportKind: kind, target: target || null, roomId: state.roomId || roomId };
        render();
    }
    var REASONS = [
        ['spam', 'Spam'], ['harassment', 'Harassment'], ['hate', 'Hate'], ['sexual', 'Sexual content'],
        ['scam', 'Scam'], ['violence', 'Violence'], ['self_harm', 'Self-harm'],
        ['minor_safety', 'Child safety'], ['other', 'Something else']
    ];
    function renderSub(body) {
        var sv = subview;
        if (sv.kind === 'confirm') {
            add(body, add(card('info'), el('h3', {}, sv.title), p(sv.text), actions(
                button('Cancel', 'confirm-no', function () { subview = null; if (state.roomId) render(); else closeView(); }),
                button(sv.yes, 'confirm-yes', function () { subview = null; sv.action(); if (state.roomId) render(); }, 'danger'))));
            return;
        }
        var form = el('form', { 'class': 'roomcard' });
        var who = sv.target && state.parts[sv.target] ? state.parts[sv.target].username : '';
        add(form, el('h3', {}, sv.reportKind === 'speaker' ? 'Report ' + (who || 'this player') : 'Report this room'));
        var select = el('select', { id: 'bqAudioReportReason', name: 'reason', 'class': 'input' });
        select.appendChild(el('option', { value: '' }, 'Choose a reason'));
        REASONS.forEach(function (r) { select.appendChild(el('option', { value: r[0] }, r[1])); });
        var note = el('textarea', { 'class': 'input', id: 'bqAudioReportNote', name: 'note', maxlength: '300', rows: '3' });
        var send = el('button', { type: 'submit', 'class': 'primary', 'data-bqac': 'report-send' }, 'Send report');
        add(form, add(el('label', { for: 'bqAudioReportReason' }, 'Reason'), select),
            add(el('label', { for: 'bqAudioReportNote' }, 'Anything to add? (optional)'), note),
            actions(send, button('Cancel', 'report-cancel', function () {
                subview = null;
                if (!state.roomId && sv.returnNotice) { message = sv.returnNotice; view = 'notice'; }
                render();
            })));
        form.addEventListener('submit', function (e) {
            e.preventDefault();
            if (send.disabled) return;
            if (!select.value) { select.focus(); return; }
            send.disabled = true;
            var data = { roomId: sv.roomId, kind: sv.reportKind, reason: select.value, note: note.value };
            if (sv.target) data.targetUid = sv.target;
            core.call('audioRoomReport', data).then(function () {
                if (subview !== sv) return;
                subview = null;
                if (state.roomId) message = { text: 'Thanks. The team will review this report.', inline: true };
                else { message = { title: 'Report sent', text: 'Thanks. The team will review this report.' }; view = 'notice'; }
                render(); announce('Thanks. The team will review this report.');
            }).catch(function (e2) {
                send.disabled = false;
                add(form, el('p', { role: 'alert' }, textOf(e2)));
            });
        });
        add(body, form);
    }

    function personRow(x) {
        var row = el('div', { 'class': 'personline' });
        var role = x.role === 'host' ? '👑 Host' : x.role === 'cohost' ? '⭐ Co-host' : x.role === 'speaker' ? '🎤 Speaker' : 'Listener';
        var info = el('span', { 'class': 'notranslate', translate: 'no' },
            nameOf(x) + ' · ' + role + (x.handRaised ? ' · ✋ wants to speak' : '') + (x.mutedByMod ? ' · muted by host' : ''));
        row.appendChild(info);
        if (x.uid === me()) return row;
        var a = actions();
        if (core.isMod()) {
            if (x.role === 'listener') a.appendChild(button('Invite to speak', 'invite-' + x.uid, function () {
                core.setRole(x.handRaised ? 'accept_hand' : 'invite_speaker', x.uid);
            }));
            if (x.role === 'listener' && x.handRaised) a.appendChild(button('Decline', 'decline-' + x.uid, function () {
                core.setRole('decline_hand', x.uid);
            }));
            if ((x.role === 'speaker' || x.role === 'cohost') && (x.role !== 'cohost' || state.role === 'host')) {
                a.appendChild(button(x.mutedByMod ? 'Allow mic' : 'Mute for everyone', 'modmute-' + x.uid, function () {
                    core.modMute(x.uid, !x.mutedByMod);
                }));
            }
            if (x.role === 'speaker') a.appendChild(button('Move to listeners', 'down-' + x.uid, function () { core.setRole('move_to_listener', x.uid); }));
            if (state.role === 'host' && x.role !== 'cohost') a.appendChild(button('Make co-host', 'co-' + x.uid, function () { core.setRole('make_cohost', x.uid); }));
            if (state.role === 'host' && x.role === 'cohost') a.appendChild(button('Remove co-host', 'unco-' + x.uid, function () { core.setRole('remove_cohost', x.uid); }));
            if (x.role !== 'host' && !(x.role === 'cohost' && state.role !== 'host')) a.appendChild(button('Remove', 'remove-' + x.uid, function () {
                confirmBox('Remove ' + (x.username || 'this player') + '?', 'They won’t be able to rejoin this room.', 'Remove', function () {
                    core.call('audioRoomRemove', { roomId: state.roomId, targetUid: x.uid }).catch(inlineError);
                });
            }, 'danger'));
        }
        if (isStage(x)) {
            var mapped = Object.keys(tracks).some(function (id) { return tracks[id].uid === x.uid; });
            if (mapped) a.appendChild(button(localMuted[x.uid] ? 'Hear again' : 'Mute for me', 'local-' + x.uid, function () {
                localMuted[x.uid] = !localMuted[x.uid];
                applyLocalMute(); render();
            }));
        }
        a.appendChild(button('Report', 'report-' + x.uid, function () { openReport('speaker', x.uid); }));
        row.appendChild(a);
        return row;
    }

    function limits() {
        var s = entry.status() || {};
        var fromServer = s.limits || {};
        var local = window.bqAudioRoomsConfig || {};
        function pick(k) {
            var v = Number(fromServer[k] != null ? fromServer[k] : local[k]);
            return isFinite(v) && v > 0 ? v : null;
        }
        return {
            maxSpeakers: pick('maxSpeakers'),
            hostGraceSeconds: pick('hostGraceSeconds'),
            maxRoomMinutes: pick('maxRoomMinutes'),
            maxLiveRooms: pick('maxLiveRooms')
        };
    }
    function visibleSpeakerCap() {
        return limits().maxSpeakers || CONFIG.fallbackVisibleSpeakers;
    }

    function renderRoom(body) {
        var all = present(), speakers = all.filter(isStage), listeners = all.filter(function (x) { return !isStage(x); });
        var mine = state.parts[me()] || {};
        var cc = connectionCard();
        if (cc) add(body, cc);
        if (message && message.text) add(body, add(card(), p(message.text),
            button('Dismiss', 'dismiss', function () { message = null; render(); })));

        var s = entry.status() || {};
        var lim = limits();
        var st = el('section', { 'class': 'stage', 'aria-label': 'On stage' });
        var cap = lim.maxSpeakers;
        add(st, el('div', { 'class': 'row' }, null, [
            el('h3', { 'class': 'section' }, 'On stage'),
            el('span', { 'class': 'small muted' }, cap ? speakers.length + ' of ' + cap + ' seats' : speakers.length + ' on stage')
        ]));
        var grid = el('div', { 'class': 'people' });
        stage().forEach(function (x) {
            var role = x.role === 'host' ? 'Host' : x.role === 'cohost' ? 'Co-host' : 'Speaker';
            if (x.mutedByMod) role = 'Muted · ' + role;
            if (x.uid === me() && !state.micOn && !x.mutedByMod) role = 'Mic off · ' + role;
            var person = el('button', { type: 'button', 'class': 'person', 'data-bqac': 'person-' + x.uid,
                'aria-label': x.uid === me() ? nameOf(x) + ', ' + role : 'Options for ' + (x.username || 'Player') + ', ' + role }, null, [
                avatar(x),
                el('span', { 'class': 'pname notranslate', translate: 'no', title: x.username || 'Player' }, nameOf(x)),
                el('span', { 'class': 'prole', 'data-role': role }, role)
            ]);
            person.addEventListener('click', function () {
                subview = { kind: 'person', uid: x.uid };
                render();
            });
            grid.appendChild(person);
        });
        add(st, grid);

        // Phase 2 only. Current servers always report both flags as false.
        if (s.nachoCaptionsEnabled === true || s.nachoVoiceEnabled === true) {
            add(st, el('div', { 'class': 'nacho' }, null, [
                el('span', { 'aria-hidden': 'true' }, '🦌'),
                el('div', {}, null, [
                    el('span', { 'class': 'tag neutral phase' }, 'Preview · Phase 2'),
                    p('Nacho’s seat is a phase 2 preview.'),
                    p('Nacho does not monitor audio in phase 1.', 'small muted')
                ])
            ]));
        }
        add(body, st);

        if (s.nachoCaptionsEnabled === true) {
            var on = remember('bqAudioCaptions') === '1';
            var capBtn = button(on ? 'Hide captions (preview)' : 'Show captions (preview)', 'captions', function () {
                remember('bqAudioCaptions', on ? '0' : '1'); render();
            });
            capBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
            add(body, capBtn);
            if (on) add(body, el('div', { id: 'bqAudioCaptions', 'class': 'captions' + (captionText ? '' : ' empty') }, captionText || ''));
        }

        var hands = listeners.filter(function (x) { return x.handRaised; });
        var audience = el('div', { 'class': 'listeners' });
        var listenerRow = el('div', { 'class': 'listenerrow' });
        add(listenerRow, el('span', { 'class': 'small muted grow' },
            'Listening · ' + listeners.length + (hands.length ? ' · ✋ ' + hands.length + (hands.length === 1 ? ' hand raised' : ' hands raised') : '') +
            (speakers.length > stage().length ? ' · +' + (speakers.length - stage().length) + ' more on stage' : '')),
            button('Everyone', 'everyone', function () { subview = { kind: 'people' }; render(); }));
        add(audience, listenerRow);
        if (listeners.length) {
            var stack = el('div', { 'class': 'stackav', 'aria-hidden': 'true' });
            listeners.slice(0, 6).forEach(function (x) { stack.appendChild(avatar(x, 'xs')); });
            add(audience, stack);
        }
        add(body, audience);

        if (core.isMod() && hands.length) {
            var queue = card();
            add(queue, el('h3', {}, 'Raised hands · ' + hands.length));
            hands.forEach(function (x) {
                var full = cap && speakers.length >= cap;
                var invite = button('Invite to speak', 'queue-' + x.uid, function () { core.setRole('accept_hand', x.uid); }, 'primary');
                if (full) invite.disabled = true;
                add(queue, el('div', { 'class': 'personline' }, null, [
                    el('span', { 'class': 'grow lineb notranslate', translate: 'no' }, (x.username || 'Player') + ' · ✋'),
                    invite,
                    button('Decline', 'queue-no-' + x.uid, function () { core.setRole('decline_hand', x.uid); }, 'ghost')
                ]));
            });
            if (cap && speakers.length >= cap) add(queue, p('The stage is full. Move someone to listeners to bring another player up.', 'small muted'));
            add(body, queue);
        }

        var roleText = state.role === 'listener'
            ? (mine.handRaised ? 'Your hand is up! The host can invite you to speak. Keep listening.' : 'You’re listening with your mic off. Raise your hand to ask to speak.')
            : mine.mutedByMod ? 'A host muted you. You can keep listening.'
            : state.micOn ? 'Everyone in the room can hear you.'
            : state.role === 'host' && all.length <= 1 ? 'You’re live! Wait for a few people, then tap Talk to say hello.'
            : 'You’re on stage. Tap Talk when you’re ready.';
        add(body, el('div', { 'class': 'statusline info' }, roleText));

        renderMic(body);
        if (audioBlocked) {
            add(body, add(card('info'), p('Your browser paused the sound.'),
                button('Tap to hear the room', 'play', playAll, 'primary')));
        }

        if (greeting) {
            add(body, add(card(), el('h3', {}, 'Your first live room 🎉'),
                p('No need to talk. Send a little wave to say hi!'),
                actions(button('👋 Say hi', 'say-hi', function () {
                    greeting = false; remember('bqAudioGreeted', '1'); react('👏'); render();
                }, 'primary'), button('Not now', 'say-hi-no', function () {
                    greeting = false; remember('bqAudioGreeted', '1'); render();
                }))));
        }

        var foot = el('div', { 'class': 'roomfoot' });
        var controls = el('div', { 'class': 'controls' });
        if (state.role === 'listener') {
            var h = button(mine.handRaised ? '✋ Lower hand' : '✋ Raise hand', 'hand', raise,
                'main handbtn' + (mine.handRaised ? '' : ' primary'));
            h.setAttribute('aria-pressed', mine.handRaised ? 'true' : 'false');
            h.setAttribute('aria-keyshortcuts', 'Alt+Shift+H');
            controls.appendChild(h);
        } else {
            var t = button(state.micOn ? '🎙️ Mute mic' : '🎙️ Talk', 'talk', talk,
                'main handbtn' + (state.micOn ? '' : ' primary'));
            t.setAttribute('aria-pressed', state.micOn ? 'true' : 'false');
            t.setAttribute('aria-keyshortcuts', 'Alt+Shift+M');
            if (mine.mutedByMod) { t.disabled = true; t.textContent = '🔇 Muted by host'; }
            controls.appendChild(t);
        }
        controls.appendChild(button('React', 'react-open', function () { subview = { kind: 'reactions' }; render(); }, 'secondary'));
        controls.appendChild(button('More', 'more', function () { subview = { kind: 'options' }; render(); }, 'secondary'));
        add(foot, controls);
        if (state.role === 'speaker') {
            add(foot, button('Move to listeners', 'step-down', function () { core.setRole('move_to_listener', me()); }, 'ghost full'));
        }
        add(foot, p(state.role === 'host'
            ? 'Leaving or ending the room closes it for everyone. Hidden for 2 minutes: another player becomes host.'
            : 'Back to chat keeps you listening. Hidden for 2 minutes: you leave the room.', 'micnote'));
        add(body, foot);
        add(body, el('div', { id: 'bqAudioReactionFeed', 'class': 'floating', 'aria-hidden': 'true' }));

        if (subview) {
            var scrim = el('div', { 'class': 'scrim' });
            var sheet = el('div', { 'class': 'sheet', role: 'dialog', 'aria-modal': 'true' });
            scrim.appendChild(sheet);
            var closeSheet = function () { subview = null; render(); };
            if (subview.kind === 'people') {
                sheet.setAttribute('aria-label', 'Everyone here');
                add(sheet, el('h2', {}, (core.isMod() ? 'Host tools · ' : '') + 'Everyone here (' + all.length + ')'));
                speakers.concat(listeners).forEach(function (x) { sheet.appendChild(personRow(x)); });
                add(sheet, button('Close', 'sheet-close', closeSheet, 'full'));
            } else if (subview.kind === 'person') {
                var personData = state.parts[subview.uid];
                sheet.setAttribute('aria-label', 'Player options');
                add(sheet, el('h2', { 'class': 'notranslate' }, personData ? nameOf(personData) : 'Player'));
                if (personData && personData.present) {
                    var row = personRow(personData);
                    add(sheet, row);
                }
                add(sheet, button('Close', 'sheet-close', closeSheet, 'full'));
            } else if (subview.kind === 'reactions') {
                sheet.setAttribute('aria-label', 'React');
                add(sheet, el('h2', {}, 'Send a little love'), p('Listeners can react too. No mic needed.', 'small muted'));
                var em = el('div', { 'class': 'emojis' });
                (s.reactions || ['👏', '🔥', '🧡', '😂', '👍']).forEach(function (emo, i) {
                    var b = button(emo, 'react-' + i, function () { subview = null; render(); react(emo); });
                    b.setAttribute('aria-label', 'React ' + emo);
                    em.appendChild(b);
                });
                add(sheet, em, button('Close', 'sheet-close', closeSheet, 'full'));
            } else if (subview.kind === 'options') {
                sheet.setAttribute('aria-label', 'Room options');
                add(sheet, el('h2', {}, 'Room options'),
                    p('Audio rooms aren’t recorded. If this browser tab stays hidden for 2 minutes, you’ll leave the room automatically.' +
                        (state.role === 'host' ? ' Because you’re the host, a co-host becomes host, or the longest-serving speaker if there is no co-host. If only listeners remain, the longest-serving listener becomes host.' : '')));
                var timing = [];
                if (lim.hostGraceSeconds) timing.push('If the host disconnects, another player becomes host after about 2 minutes.');
                else timing.push('If the host disconnects, another player becomes host after about 2 minutes.');
                if (lim.maxRoomMinutes) timing.push('Rooms last up to ' + lim.maxRoomMinutes + ' minutes.');
                add(sheet, p(timing.join(' '), 'small muted'));
                add(sheet, button('Everyone here', 'options-people', function () { subview = { kind: 'people' }; render(); }, 'full'),
                    button('Report this room', 'report-room', function () { openReport('room'); }, 'full'));
                if (core.isMod()) {
                    add(sheet, button('End room for everyone', 'end', function () {
                        confirmBox('End this room for everyone?', 'Everyone will go back to chat.', 'End room for everyone', function () {
                            core.call('audioRoomEnd', { roomId: state.roomId }).then(function () {
                                terminal({ title: 'This room has ended', text: 'You ended the room. Thanks for hosting!' });
                            }).catch(inlineError);
                        });
                    }, 'danger full'));
                }
                add(sheet, p('Keyboard: Alt+Shift+M to talk or mute, Alt+Shift+H to raise or lower your hand, Esc to go back.', 'small muted'),
                    button('Close', 'sheet-close', closeSheet, 'full'));
            } else {
                renderSub(sheet);
                sheet.setAttribute('aria-label', subview.kind === 'report' ? 'Report' : 'Confirm');
            }
            add(body.parentNode || body, scrim);
        }
    }
    var captionText = '';

    function renderNotice(body) {
        var m = message || {};
        var c = card();
        if (m.title) add(c, el('h3', {}, m.title));
        add(c, p(m.text || ''));
        var a = actions();
        if (m.kind === 'error' && m.retry && roomId) a.appendChild(button('Retry', 'notice-retry', retry, 'primary'));
        if (m.kind === 'cap' && createDraft) a.appendChild(button('Back to room name', 'notice-create', function () {
            message = null; view = 'create'; render();
        }));
        a.appendChild(button('See live rooms', 'notice-list', backToList, m.kind === 'error' ? '' : 'primary'));
        if (m.report) a.appendChild(button('Report room', 'notice-report', function () {
            var previousNotice = message;
            roomId = m.report;
            view = 'report';
            subview = { kind: 'report', reportKind: 'room', roomId: m.report, returnNotice: previousNotice };
            render();
        }));
        a.appendChild(button('Back to chat', 'notice-back', closeView));
        add(c, a); add(body, c);
    }

    function render() {
        if (view === 'closed') { placement(); updateMini(true); return; }
        if (!allowed() && !state.roomId) { clearAll(); return; }
        placement();
        if (!panel) { updateMini(true); return; }

        var active = document.activeElement;
        var focusKey = active && panel.contains(active) ? active.getAttribute('data-bqac') : null;
        var activeId = active && panel.contains(active) ? active.id : null;
        var oldBody = panel.querySelector('.scroll');
        var scroll = oldBody ? oldBody.scrollTop : 0;
        var selection = null;
        if (activeId && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
            try { selection = [active.selectionStart, active.selectionEnd, active.value]; } catch (e) {}
        }

        if (observer) { observer.disconnect(); visibleEls.clear(); }
        panel.textContent = '';
        var title = view === 'room' || view === 'joining' ? (room.title || 'Audio room') :
            view === 'create' ? 'Start a room' : '🎙️ Live audio';
        var head = el('div', { 'class': 'roomhead' });
        var back = el('div', { 'class': 'backline' });
        var close = button('‹ Back to chat', 'panel-close', minimize, 'ghost');
        close.setAttribute('aria-label', state.roomId || core.isJoining() ? 'Minimize audio room and keep listening' : 'Close live audio');
        back.appendChild(close);
        if (state.roomId) back.appendChild(button('Leave', 'header-leave', requestLeave, 'danger leave'));
        add(head, back, el('h2', { id: 'bqAudioRoomTitle', 'class': 'notranslate', translate: 'no' }, title));
        if (state.roomId) {
            add(head, el('div', { 'class': 'actions' }, null, [
                el('span', { 'class': 'tag' }, 'Live'),
                el('span', { 'class': 'tag neutral' }, present().length + ' in room'),
                el('span', { 'class': 'tag neutral' }, 'Not recorded')
            ]));
        }
        if (hostNotice && view === 'room' && state.roomId) {
            var previousNotice = $('bqAudioHostNotice');
            if (previousNotice) previousNotice.remove();
            head.appendChild(hostNoticeElement());
        }
        var body = el('div', { 'class': 'scroll' });
        add(panel, head);
        if (state.roomId) {
            add(panel, el('div', { id: 'bqAudioAiIndicator', role: 'status', 'class': 'statusline info' },
                state.indicatorText || "Nacho moderates this room. Audio isn't recorded or AI-checked yet."));
        }
        add(panel, body);

        if (view === 'list') renderList(body);
        else if (view === 'create') renderCreate(body);
        else if (view === 'joining') {
            var cc = connectionCard();
            if (cc) add(body, cc);
            if (!creating) add(body, actions(button('Cancel', 'cancel-join', cancelJoining)));
        } else if (view === 'room') {
            if (state.roomId) renderRoom(body);
            else {
                var c2 = connectionCard(); if (c2) add(body, c2);
            }
        } else if (view === 'notice') renderNotice(body);
        else if (view === 'report' && subview) renderSub(body);

        body.scrollTop = scroll;
        if (focusKey || activeId) {
            var next = null;
            if (activeId) next = $(activeId);
            if (!next && focusKey) {
                var nodes = panel.querySelectorAll('[data-bqac]');
                for (var i = 0; i < nodes.length; i++) if (nodes[i].getAttribute('data-bqac') === focusKey) { next = nodes[i]; break; }
            }
            if (next && next.focus) {
                try {
                    next.focus({ preventScroll: true });
                    if (selection && next.setSelectionRange) { next.value = selection[2]; next.setSelectionRange(selection[0], selection[1]); }
                } catch (e) {}
            }
        }
        observeAvatars();
        paintLevels();
        updateMini(true);
    }

    function applyLocalMute() {
        Object.keys(tracks).forEach(function (id) {
            var t = tracks[id];
            if (t.audio) t.audio.muted = !!(t.uid && localMuted[t.uid]);
        });
    }
    function playAll() {
        var jobs = Object.keys(state.audioEls).map(function (id) {
            try { return Promise.resolve(state.audioEls[id].play()); }
            catch (e) { return Promise.reject(e); }
        });
        Promise.all(jobs).then(function () {
            audioBlocked = false; render();
        }).catch(function () { audioBlocked = true; render(); });
    }
    function trackName(uid) {
        try {
            if (!window.crypto || !crypto.subtle || !window.TextEncoder) return Promise.resolve(null);
            return crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(uid))).then(function (buf) {
                return 'mic-' + Array.from(new Uint8Array(buf)).map(function (b) {
                    return ('0' + b.toString(16)).slice(-2);
                }).join('').slice(0, 16);
            }).catch(function () { return null; });
        } catch (e) { return Promise.resolve(null); }
    }
    function resolveTracks() {
        Object.keys(tracks).forEach(function (id) {
            var t = tracks[id];
            var mid = t.transceiver && t.transceiver.mid;
            if (mid != null && mapping.mid[String(mid)]) t.uid = mapping.mid[String(mid)];
            if (!t.uid && mapping.single) t.uid = mapping.single;
        });
        applyLocalMute();
    }
    function subscribed(d) {
        var pc = d.pc;
        conn = pc.connectionState === 'connected' ? 'connected' : 'connecting';
        if (conn === 'connecting' && !slowTimer) armSlow();
        var returned = d.tracks || [];
        if (d.want.length === 1 && (!returned.length || returned.length === 1) && !Object.keys(tracks).length && !Object.keys(mapping.mid).length) {
            mapping.single = d.want[0];
        } else if (d.want.length) {
            // A later subscription can contain more speakers. Assign the
            // previous single mapping to existing tracks before clearing it.
            resolveTracks();
            mapping.single = null;
        }
        Promise.all(d.want.map(function (uid) {
            return trackName(uid).then(function (n) { return { uid: uid, name: n }; });
        })).then(function (pairs) {
            if (state.pc !== pc) return;
            returned.forEach(function (t) {
                var found = pairs.filter(function (x) { return x.name && x.name === t.trackName; })[0];
                if (!found && d.want.length === 1 && returned.length === 1) found = { uid: d.want[0] };
                if (found && t.mid != null) mapping.mid[String(t.mid)] = found.uid;
            });
            resolveTracks();
        });
    }
    function analyserFor(id, stream) {
        if (analysers[id]) return analysers[id];
        try {
            var ctx = typeof window.getSharedAudioContext === 'function' ? window.getSharedAudioContext() : null;
            if (!ctx) return null;
            var source = ctx.createMediaStreamSource(stream);
            var an = ctx.createAnalyser();
            an.fftSize = 256;
            source.connect(an);
            // Silent sink keeps analysis running without duplicating playback.
            var sink = ctx.createGain();
            sink.gain.value = 0;
            an.connect(sink);
            sink.connect(ctx.destination);
            analysers[id] = { source: source, an: an, sink: sink, data: new Uint8Array(an.fftSize) };
            return analysers[id];
        } catch (e) { return null; }
    }
    function levelOf(id, stream) {
        var a = analyserFor(id, stream);
        if (!a) return 0;
        a.an.getByteTimeDomainData(a.data);
        var sum = 0;
        for (var i = 0; i < a.data.length; i++) {
            var v = (a.data[i] - 128) / 128;
            sum += v * v;
        }
        return Math.sqrt(sum / a.data.length);
    }
    function dropAnalyser(id) {
        var a = analysers[id];
        if (!a) return;
        try { a.source.disconnect(); a.an.disconnect(); a.sink.disconnect(); } catch (e) {}
        delete analysers[id];
    }
    function observeAvatars() {
        if (!window.IntersectionObserver) return;
        if (!observer) {
            observer = new IntersectionObserver(function (entries) {
                entries.forEach(function (en) {
                    en.target.classList.toggle('offscreen', !en.isIntersecting);
                    if (en.isIntersecting) visibleEls.add(en.target);
                    else visibleEls.delete(en.target);
                });
            });
        }
        document.querySelectorAll('#bqAudioRoomPanel [data-avatar], #bqAudioMiniBar [data-avatar]').forEach(function (a) {
            observer.observe(a);
        });
    }
    function anyAudioViewVisible() {
        if (document.hidden) return false;
        if (panel && expanded) return true;
        return !!mini;
    }
    function syncAnimationVisibility() {
        document.documentElement.classList.toggle('bqac-hidden', !!document.hidden);
        if (document.hidden) {
            levels = {};
            document.querySelectorAll('.bq-audio-ui .floating span').forEach(function (n) { n.remove(); });
            paintLevels();
        }
    }
    function paintLevels() {
        document.querySelectorAll('#bqAudioRoomPanel [data-avatar], #bqAudioMiniBar [data-avatar]').forEach(function (a) {
            var uid = a.getAttribute('data-avatar');
            var lv = levels[uid] || 0;
            var on = !document.hidden && lv > 0.015;
            a.classList.toggle('speaking', on);
            if (on) a.style.setProperty('--level', String(Math.min(1.18, 1 + lv * 2)));
            var person = a.closest ? a.closest('.person') : null;
            if (person) {
                person.classList.toggle('talking', on);
                var role = person.querySelector('.prole');
                if (role) {
                    var base = role.getAttribute('data-role') || '';
                    var text = on ? 'Speaking · ' + base : base;
                    if (role.textContent !== text) role.textContent = text;
                }
            }
        });
    }
    function speakingNames() {
        return Object.keys(levels).filter(function (u) { return levels[u] > 0.015; })
            .map(function (u) { return nameOf(state.parts[u]); });
    }
    function tick() {
        ticks++;
        if (!state.roomId) return;
        var now = Date.now();
        if (document.hidden && hiddenAt && now - hiddenAt >= 120000) {
            autoLeave(); return;
        }
        if (now - lastBeat >= 25000) {
            lastBeat = now;
            var id = state.roomId;
            core.call('audioRoomHeartbeat', { roomId: id, selfMuted: !state.micOn, hidden: !!document.hidden, hostHandoff: true }).then(function () {
                if (state.roomId === id && heartbeatFailed) {
                    heartbeatFailed = false;
                    if (state.pc && (state.pc.connectionState === 'connected' || !Object.keys(state.subscribed).length)) {
                        conn = 'connected'; clearSlow(); render();
                    }
                }
            }).catch(function (e) {
                if (state.roomId === id) { heartbeatFailed = true; handleError(e, 'heartbeat'); }
            });
        }
        if (!anyAudioViewVisible()) return;
        resolveTracks();
        var next = {};
        Object.keys(tracks).forEach(function (id) {
            var t = tracks[id];
            if (!t.uid || t.track.readyState === 'ended') return;
            var part = state.parts[t.uid];
            if (!part || !part.present || part.mutedByMod || localMuted[t.uid]) return;
            next[t.uid] = Math.max(next[t.uid] || 0, levelOf(id, t.stream));
        });
        var self = me();
        if (state.mic && state.micOn && self) next[self] = levelOf('local', state.mic);
        else dropAnalyser('local');
        levels = next;
        paintLevels();
        if (mini) updateMiniText();
        if (!document.hidden && mini && ticks % 4 === 0 && mini.classList.contains('bqac-floating')) avoidNacho();
    }
    var lastBeat = 0, heartbeatFailed = false;

    function autoLeave() {
        hiddenAt = 0;
        var wasHost = state.role === 'host';
        if (core.isJoining() && !state.roomId) {
            core.cancelJoin();
            clearSlow();
            showMessage({ title: 'You left the room', text: 'You were away for 2 minutes, so we stopped connecting.' });
            return;
        }
        if (!state.roomId) return;
        var id = state.roomId;
        message = {
            kind: 'auto',
            title: 'You left the room',
            text: wasHost ? 'This tab was hidden for 2 minutes, so you left the room. Another player becomes host if anyone is still here; otherwise the room ends.'
                : 'This tab was hidden for 2 minutes, so we disconnected you to save data and battery. You can join again if the room is still live.'
        };
        view = 'notice'; conn = 'ended'; expanded = true;
        core.close();
        var autoMessage = message;
        core.call('audioRoomLeave', { roomId: id, handoff: true }).then(function (r) {
            if (message !== autoMessage || view !== 'notice' || !wasHost || !r) return;
            autoMessage.text = r.transferred ? ('This tab was hidden for 2 minutes, so you left the room. ' + (r.newHostName || 'Another player') + ' is the host now') :
                r.ended ? 'This tab was hidden for 2 minutes. No other eligible player was left, so the room ended.' :
                'This tab was hidden for 2 minutes, so you left the room.';
            render();
            announce(autoMessage.text);
        }).catch(function () {
            if (message !== autoMessage || view !== 'notice' || !wasHost) return;
            autoMessage.text = 'This tab was hidden for 2 minutes, so we disconnected you. We couldn’t confirm the host transfer yet; the server will check the room.';
            render();
        });
        render();
    }

    function startTimer() {
        if (timer) return;
        lastBeat = Date.now();
        timer = setInterval(tick, 250);
    }
    function cleanupLocal() {
        hostNotice = '';
        hostNoticeSeq = 0;
        clearInterval(timer); timer = null;
        clearSlow();
        Object.keys(analysers).forEach(dropAnalyser);
        tracks = {}; mapping = { mid: {}, pending: [] }; levels = {};
        previous = null; reactionsReady = false;
        audioBlocked = false; heartbeatFailed = false;
        hiddenAt = 0;
        if (observer) { observer.disconnect(); visibleEls.clear(); }
        if (mini) { mini.remove(); mini = null; }
    }

    function composerSlot(body) {
        var input = body.querySelector('#globalChatInput');
        if (!input) {
            var faction = body.querySelector('#gcFactionPane');
            if (faction) input = faction.querySelector('textarea, input[type="text"], input:not([type])');
        }
        if (!input) return null;
        var n = input;
        while (n && n.parentNode !== body) n = n.parentNode;
        return n || null;
    }
    function placeMini() {
        if (!mini) return;
        var sf = entry.overlayOpen() ? entry.surfaceOverlay() : null;
        var body = sf && sf.body;
        if (body) {
            var slot = composerSlot(body);
            mini.classList.remove('bqac-floating');
            mini.classList.add('bqac-docked');
            mini.style.bottom = '';
            if (slot) {
                if (mini.nextSibling !== slot || mini.parentNode !== body) body.insertBefore(mini, slot);
            } else if (mini.parentNode !== body) body.appendChild(mini);
        } else {
            if (mini.parentNode !== document.body) document.body.appendChild(mini);
            mini.classList.remove('bqac-docked');
            mini.classList.add('bqac-floating');
            avoidNacho();
        }
    }
    function avoidNacho() {
        if (!mini || !mini.classList.contains('bqac-floating')) return;
        mini.style.bottom = '';
        var r = mini.getBoundingClientRect();
        var lift = 0;
        ['nacho-avatar', 'nacho-toggle', 'nacho-bubble', 'chatOverlayBtn'].forEach(function (id) {
            var n = $(id);
            if (!n) return;
            var b = n.getBoundingClientRect();
            if (!b.width || !b.height) return;
            var cs = window.getComputedStyle(n);
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return;
            if (id === 'nacho-bubble' && !n.classList.contains('show')) return;
            if (r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top) {
                lift = Math.max(lift, r.bottom - b.top + 8);
            }
        });
        if (lift > 0) mini.style.bottom = Math.ceil(window.innerHeight - r.bottom + lift) + 'px';
    }
    function miniStatus() {
        if (hostNotice && conn !== 'reconnecting') return hostNotice;
        if (conn === 'reconnecting') return 'Reconnecting…';
        if (conn === 'joining' || conn === 'connecting') return 'Connecting…';
        if (core.isJoining() && !state.roomId) return 'Connecting…';
        var names = speakingNames();
        var mic = state.micOn ? 'Mic on' : 'Mic off';
        if (names.length === 1) return names[0] + (names[0] === 'You' ? ' are speaking' : ' is speaking') + ' · ' + mic;
        if (names.length > 1) return names[0] + ' and ' + (names.length - 1) + ' more speaking · ' + mic;
        return 'Listening · ' + mic;
    }
    function updateMiniText() {
        if (!mini) return;
        var s = mini.querySelector('.miniopen small');
        var t = miniStatus();
        if (s && s.textContent !== t) s.textContent = t;
        var speaker = Object.keys(levels).filter(function (u) { return levels[u] > 0.015; })[0];
        var chosen = (speaker && state.parts[speaker]) || stage()[0];
        var holder = mini.querySelector('.miniopen');
        var current = holder && holder.querySelector('[data-avatar]');
        if (chosen && (!current || current.getAttribute('data-avatar') !== chosen.uid)) {
            var a = avatar(chosen, 'sm');
            if (current) holder.replaceChild(a, current);
            else holder.insertBefore(a, holder.firstChild);
        }
    }
    function updateMini(force) {
        var active = !!state.roomId || (core.isJoining() && view !== 'closed');
        if (!active || (expanded && panel)) {
            if (mini) { mini.remove(); mini = null; }
            return;
        }
        ensureCss();
        if (!mini) {
            mini = el('div', { id: 'bqAudioMiniBar', 'class': 'mini bq-audio-ui', role: 'region', 'aria-label': 'Connected audio room' });
            force = true;
        }
        var sig = [state.roomId, room.title, state.role, !!state.micOn, !!((state.parts[me()] || {}).mutedByMod)].join('|');
        if (mini.getAttribute('data-sig') !== sig) {
            mini.setAttribute('data-sig', sig);
            mini.textContent = '';
            var open = el('button', { type: 'button', 'class': 'miniopen', 'aria-label': 'Return to audio room' });
            var text = el('span', { 'class': 'grow' }, null, [
                el('b', { 'class': 'notranslate', translate: 'no' }, room.title || 'Audio room'),
                el('small', {}, miniStatus())
            ]);
            var first = stage()[0];
            if (first) open.appendChild(avatar(first, 'sm'));
            open.appendChild(text);
            open.addEventListener('click', function () {
                expanded = true; view = state.roomId ? 'room' : 'joining'; render(); focusPanel();
            });
            mini.appendChild(open);
            var control;
            if (state.role === 'listener') {
                control = button('✋', 'mini-hand', raise, 'btn icon');
                control.setAttribute('aria-label', 'Raise or lower hand');
            } else if (state.roomId) {
                control = button(state.micOn ? '🎙️' : '🔇', 'mini-talk', talk, 'btn icon' + (state.micOn ? ' primary' : ''));
                control.setAttribute('aria-label', state.micOn ? 'Mute mic' : 'Talk');
                control.setAttribute('aria-pressed', state.micOn ? 'true' : 'false');
            }
            if (control) mini.appendChild(control);
            mini.appendChild(button('Leave', 'mini-leave', requestLeave, 'btn leave'));
        }
        var miniIndicator = mini.querySelector('#bqAudioMiniAiIndicator');
        if (state.roomId) {
            if (!miniIndicator) {
                miniIndicator = el('div', { id: 'bqAudioMiniAiIndicator', role: 'status' });
                miniIndicator.style.cssText = 'flex-basis:100%;font-size:12px;line-height:1.3;padding:2px 8px;';
                mini.appendChild(miniIndicator);
            }
            var indicator = state.indicatorText || "Nacho moderates this room. Audio isn't recorded or AI-checked yet.";
            if (miniIndicator.textContent !== indicator) miniIndicator.textContent = indicator;
            mini.style.flexWrap = 'wrap';
            mini.style.height = 'auto';
        } else if (miniIndicator) miniIndicator.remove();
        placeMini();
        updateMiniText();
        paintLevels();
    }

    function clearAll() {
        if (core.isJoining()) core.cancelJoin();
        retrying = true;
        if (state.roomId) {
            var id = state.roomId;
            core.close();
            // Release the seat when the same signed-in user can still do so.
            if (me()) core.call('audioRoomLeave', { roomId: id }).catch(function () {});
        }
        retrying = false;
        cleanupLocal();
        view = 'closed'; expanded = false; subview = null; message = null;
        if (panel) { panel.remove(); panel = null; }
        if (mini) { mini.remove(); mini = null; }
        loadSeq++; checking = false;
    }

    function endCopy(data) {
        var why = data && data.endReason;
        if (why === 'host_left') return 'The host left, so the room ended. Thanks for dropping in!';
        if (why === 'time_limit') return 'This room reached its time limit. Start a new one or find another room.';
        if (why === 'no_host') return 'No host was here, so the room closed.';
        if (why === 'admin_closed') return 'The team closed this room.';
        return 'Thanks for dropping in. See what else is live.';
    }

    function onPeer(pc) {
        function changed() {
            if (state.pc !== pc || !state.roomId) return;
            var c = pc.connectionState || pc.iceConnectionState;
            if (c === 'connected' || c === 'completed') {
                if (conn !== 'connected') {
                    conn = 'connected'; clearSlow(); render(); announce('Connected to the audio room.');
                }
            } else if (c === 'disconnected' || c === 'failed') {
                if (conn !== 'reconnecting') {
                    conn = 'reconnecting';
                    // Stop sending audio while the connection is uncertain.
                    if (state.micOn) {
                        state.mic.getAudioTracks().forEach(function (t) { t.enabled = false; });
                        state.micOn = false;
                    }
                    armSlow(); render(); announce('Connection lost. Reconnecting.');
                }
            }
        }
        pc.addEventListener('connectionstatechange', changed);
        pc.addEventListener('iceconnectionstatechange', changed);
    }

    function hostNoticeElement() {
        return el('div', { id: 'bqAudioHostNotice', 'class': 'statusline info notranslate', translate: 'no' }, hostNotice);
    }
    function event(type, data) {
        if (type === 'room') {
            var seq = Number(data.hostChangeSeq) || 0;
            if (seq && seq !== hostNoticeSeq) {
                hostNoticeSeq = seq;
                hostNotice = (data.hostName || 'Another player') + ' is the host now';
                announce(hostNotice);
                var oldNotice = $('bqAudioHostNotice');
                if (oldNotice) oldNotice.remove();
                var hd = panel && panel.querySelector('.roomhead');
                if (hd) hd.appendChild(hostNoticeElement());
                updateMiniText();
            }
            return;
        }
        if (type === 'status') return;
        if (type === 'joining') {
            if (!room || room.roomId !== data) room = Object.assign({}, room, { roomId: data });
            roomId = data;
            return;
        }
        if (type === 'open') {
            room = Object.assign({}, room, data || {}, { roomId: state.roomId });
            roomId = state.roomId;
            view = 'room'; expanded = true; subview = null; message = null;
            localMuted = retrying ? localMuted : {};
            previous = null; reactionsReady = false;
            greeting = !remember('bqAudioGreeted');
            conn = 'connecting';
            hiddenAt = document.hidden ? Date.now() : 0;
            hostNotice = '';
            hostNoticeSeq = Number(room.hostChangeSeq) || 0;
            startTimer();
            lastBeat = Date.now() - 25000;
            render();
            entry.refresh(false);
            return;
        }
        if (type === 'peer') { onPeer(data); return; }
        if (type === 'settled') {
            if (state.roomId && conn === 'connecting') {
                if (state.pc && state.pc.connectionState === 'connected') {
                    conn = 'connected'; clearSlow();
                } else if (!Object.keys(state.subscribed || {}).length) {
                    // A quiet room has no published tracks yet.
                    conn = 'connected'; clearSlow();
                }
            }
            if (queuedRetry) {
                var q = queuedRetry; queuedRetry = null;
                if (q.uid === me() && canJoin()) {
                    retryAfterCanceledHost(q);
                    return;
                }
            }
            if (view === 'joining' && !state.roomId && !creating) {
                view = 'list'; conn = 'idle';
            }
            if (view !== 'closed') preserveRender();
            else updateMini(true);
            return;
        }
        if (type === 'error') {
            var failedRoom = state.roomId;
            // Keep an existing connection only if the room itself is usable;
            // otherwise discard a partial local session.
            if (failedRoom && reason(data) !== 'premium_required' && reason(data) !== 'disabled') {
                var wasHost = state.role === 'host';
                retrying = true; core.close(); retrying = false;
                if (!wasHost) core.call('audioRoomLeave', { roomId: failedRoom }).catch(function () {});
            }
            handleError(data, 'join');
            return;
        }
        if (type === 'render') {
            var skip = roomUnchanged;
            roomUnchanged = false;
            if (skip && view === 'room' && panel && lastMicRender === mediaSignature()) { updateMini(false); return; }
            preserveRender();
            return;
        }
        if (type === 'participants') {
            var cur = {};
            present().forEach(function (x) { cur[x.uid] = x; });
            if (previous) {
                var notes = [];
                Object.keys(cur).forEach(function (u) {
                    if (!previous[u]) notes.push((cur[u].username || 'Player') + ' joined.');
                });
                Object.keys(previous).forEach(function (u) {
                    if (!cur[u]) notes.push((previous[u].username || 'Player') + ' left.');
                });
                var self = me();
                if (cur[self] && previous[self] && cur[self].role !== previous[self].role) {
                    if (cur[self].role === 'speaker' || cur[self].role === 'cohost') {
                        notes.push('You can now speak. Tap Talk when you’re ready.');
                        message = { text: 'You’re on stage! Tap Talk when you’re ready.', inline: true };
                    } else if (cur[self].role === 'listener') notes.push('You’re now listening.');
                }
                if (core.isMod()) {
                    Object.keys(cur).forEach(function (u) {
                        if (cur[u].handRaised && (!previous[u] || !previous[u].handRaised)) {
                            notes.push((cur[u].username || 'Player') + ' raised a hand.');
                        }
                    });
                }
                if (notes.length) announce(notes.length > 3 ? notes.slice(0, 2).join(' ') + ' ' + (notes.length - 2) + ' more updates.' : notes.join(' '));
            }
            var orderChanged = !previous || JSON.stringify(signature(previous)) !== JSON.stringify(signature(cur));
            previous = {};
            Object.keys(cur).forEach(function (u) { previous[u] = Object.assign({}, cur[u]); });
            roomUnchanged = !orderChanged;
            return;
        }
        if (type === 'subscribed') { subscribed(data); return; }
        if (type === 'track') {
            tracks[data.track.id] = data;
            if (data.track.addEventListener) data.track.addEventListener('ended', function () {
                if (tracks[data.track.id] === data) delete tracks[data.track.id];
            });
            resolveTracks();
            try {
                var playing = data.audio.play();
                if (playing && playing.catch) playing.catch(function (e) {
                    if (e && e.name === 'NotAllowedError') { audioBlocked = true; preserveRender(); }
                });
            } catch (e) {}
            return;
        }
        if (type === 'reactions') {
            if (!reactionsReady) { reactionsReady = true; return; }
            if (document.hidden) return;
            var feed = panel && panel.querySelector('#bqAudioReactionFeed');
            if (!feed) return;
            data.docChanges().forEach(function (c) {
                if (c.type !== 'added') return;
                var r = c.doc.data() || {};
                var allowedEmoji = (entry.status() && entry.status().reactions) || [];
                if (allowedEmoji.indexOf(r.emoji) === -1) return;
                while (feed.childNodes.length >= 12) feed.removeChild(feed.firstChild);
                var s = el('span', { 'class': reduced() ? 'static' : '' }, r.emoji);
                s.style.left = (8 + Math.floor(Math.random() * 80)) + '%';
                s.style.bottom = '0';
                feed.appendChild(s);
                var done = function () { if (s.parentNode) s.remove(); };
                s.addEventListener('animationend', done);
                setTimeout(done, 3000);
            });
            return;
        }
        if (type === 'micError') {
            var n = data && data.name;
            if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') micState = 'denied';
            else if (n === 'NotFoundError' || n === 'NotReadableError' || n === 'AbortError') micState = 'missing';
            else if (reason(data) === 'muted_by_mod') micState = 'moderated';
            else if (reason(data) === 'premium_required' || reason(data) === 'disabled') { handleError(data); return; }
            else micState = 'error';
            expanded = true; view = 'room'; render();
            announce(micState === 'denied' ? 'Your microphone is blocked. You can keep listening.' : 'Your microphone is off.');
            return;
        }
        if (type === 'heartbeatError') { handleError(data, 'heartbeat'); return; }
        if (type === 'ended') {
            message = { kind: 'ended', title: 'This room has ended', text: endCopy(data) };
            view = 'notice'; expanded = true; conn = 'ended';
            announce(message.title + '. ' + message.text);
            return;
        }
        if (type === 'removed') {
            message = { kind: 'removed', title: 'You were removed from this room', text: 'You can’t rejoin this room. You can still report it.', report: state.roomId };
            view = 'notice'; expanded = true; conn = 'ended';
            announce(message.title);
            return;
        }
        if (type === 'closing') {
            var keep = retrying || view === 'notice';
            cleanupLocal();
            if (!keep) {
                view = 'closed'; expanded = false; subview = null; micState = '';
                conn = 'idle';
            }
            // closePanel still holds the state here; schedule after it finishes.
            setTimeout(function () {
                if (state.roomId) return;
                if (retrying) return;
                if (view === 'closed') {
                    if (panel) { panel.remove(); panel = null; }
                } else if (view === 'notice' && !core.isJoining()) {
                    render();
                }
                entry.refresh(false);
            }, 0);
        }
    }
    var queuedRetry = null;
    var hostRooms = {};
    var roomUnchanged = false;
    var lastMicRender = '';
    function mediaSignature() { return [!!state.mic, !!state.micOn, state.role, micState, conn].join('|'); }

    function retryAfterCanceledHost(q) {
        // The canceled late join already left. A host's room has ended in
        // that case; the normal join error will explain it.
        join(q.room, true);
    }
    function signature(parts) {
        return Object.keys(parts).sort().map(function (u) {
            var x = parts[u];
            return [u, x.username, x.role, !!x.handRaised, !!x.mutedByMod];
        });
    }
    function preserveRender() {
        lastMicRender = mediaSignature();
        // Don't wipe a report or create form because another player joined.
        if (subview || view === 'create') {
            updateMini(true);
            return;
        }
        render();
    }

    document.addEventListener('visibilitychange', function () {
        if (document.hidden) {
            if (state.roomId || core.isJoining()) hiddenAt = Date.now();
        } else {
            if (hiddenAt && Date.now() - hiddenAt >= 120000) autoLeave();
            hiddenAt = 0;
        }
        if (state.roomId && (hiddenAt || !document.hidden)) {
            core.call('audioRoomHeartbeat', { roomId: state.roomId, selfMuted: !state.micOn, hidden: !!document.hidden, hostHandoff: true }).catch(function () {});
        }
        syncAnimationVisibility();
    });
    window.addEventListener('pagehide', function () {
        // Best effort; the server also removes stale participants.
        if (state.roomId) {
            if (state.mic) state.mic.getTracks().forEach(function (t) { t.stop(); });
        }
    });
    window.addEventListener('resize', function () { if (mini) avoidNacho(); });

    document.addEventListener('keydown', function (e) {
        var t = e.target;
        var typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
        if (e.key === 'Escape' && panel && expanded) {
            e.preventDefault(); e.stopPropagation();
            if (subview && state.roomId) { subview = null; render(); }
            else minimize();
            return;
        }
        if (!state.roomId || typing || e.repeat || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
        if (e.code === 'KeyM') {
            e.preventDefault(); e.stopImmediatePropagation();
            if (core.canSpeak()) talk();
        } else if (e.code === 'KeyH') {
            e.preventDefault(); e.stopImmediatePropagation();
            if (state.role === 'listener') raise();
        }
    }, true);

    var wasChatOpen = entry.overlayOpen();
    window.bqAudioRoomUI = {
        event: event,
        openLive: function (direct, start) {
            openLive(direct, start);
        },
        chatChanged: function () {
            var open = entry.overlayOpen();
            if (wasChatOpen && !open && expanded) {
                if (state.roomId || core.isJoining()) expanded = false;
                else closeView();
            }
            wasChatOpen = open;
            if (expanded && view !== 'closed') placement();
            updateMini(false);
        },
        unavailable: function () { clearAll(); },
        accountChanged: function () {
            // Never use the new account to leave a previous user's room.
            if (core.isJoining()) core.cancelJoin();
            retrying = true;
            if (state.roomId) core.close();
            retrying = false;
            clearAll();
        },
        setCaption: function (text) {
            captionText = text || '';
            var c = $('bqAudioCaptions');
            if (c) c.textContent = captionText;
        },
        config: function () { return CONFIG; }
    };
})();
