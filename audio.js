// Le son côté navigateur : choisir un fichier, le décoder, le lire en boucle.
// L'écran (Kotlin) vient y lire l'état et donner les ordres.
window.bk = (function () {
    var ctx = null, buf = null, src = null;
    var state = 0;            // 0 rien, 1 décodage, 2 prêt, 3 erreur
    var gen = 0;              // augmente à chaque fichier prêt
    var name = '', err = '';
    var mono = null, monoRate = 0, peaks = null;
    var playing = false, t0 = 0, off = 0, la = 0, lb = 0;
    var PEAKS = 16000;

    function ensure() {
        if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
        if (ctx.state === 'suspended') ctx.resume();
    }
    // Le navigateur ne laisse le son démarrer qu'après un geste de l'utilisateur
    ['pointerdown', 'touchend', 'click', 'keydown'].forEach(function (e) { document.addEventListener(e, ensure, true); });

    // Safari : le pincement doit aller à l'appli, pas au zoom de la page
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (e) { document.addEventListener(e, function (ev) { ev.preventDefault(); }, { passive: false }); });
    document.addEventListener('touchmove', function (ev) { if (ev.touches.length > 1) ev.preventDefault(); }, { passive: false });
    var lastTap = 0;
    document.addEventListener('touchend', function (ev) { var t = Date.now(); if (t - lastTap < 350 && ev.target && ev.target.id !== 'pick') ev.preventDefault(); lastTap = t; }, { passive: false });

    // Pincement à deux doigts : écart et milieu, lus par la forme d'onde
    var tc = 0, pd = 0, px = 0, zf = 1, pan = 0, live = false, pid = 0, py = 0;
    function track(ev) {
        var t = ev.touches; tc = t.length;
        if (tc === 0) live = false;
        if (tc >= 2) {
            if (!live) { live = true; pid++; py = (t[0].clientY + t[1].clientY) / 2; zf = 1; pan = 0; pd = 0; }
            var d = Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY), x = (t[0].clientX + t[1].clientX) / 2;
            if (ev.type === 'touchmove' && pd > 0 && d > 0) { zf *= d / pd; pan += x - px; }
            pd = d; px = x;
        } else pd = 0;
    }
    ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(function (e) { document.addEventListener(e, track, { capture: true, passive: true }); });

    function prepare(b) {
        var ch = b.numberOfChannels, n = b.length, sr = b.sampleRate;
        var datas = []; for (var c = 0; c < ch; c++) datas.push(b.getChannelData(c));
        // Mono ramené vers ~22 kHz pour l'analyse (comme sur Android)
        var step = sr >= 32000 ? 2 : 1, m = Math.floor(n / step);
        var out = new Float32Array(m), sc = 1 / (ch * step);
        for (var i = 0; i < m; i++) {
            var s = 0;
            for (var f = i * step; f < i * step + step; f++) for (var c2 = 0; c2 < ch; c2++) s += datas[c2][f];
            out[i] = s * sc;
        }
        // Niveau moyen par tranche, pour la forme d'onde
        var pk = new Float32Array(PEAKS), per = Math.max(1, Math.floor(n / PEAKS));
        for (var k = 0; k < PEAKS; k++) {
            var f0 = k * per, f1 = Math.min(n, f0 + per), sum = 0, cnt = 0;
            for (var g = f0; g < f1; g += 2) for (var c3 = 0; c3 < ch; c3++) { var v = datas[c3][g]; sum += v * v; cnt++; }
            pk[k] = cnt > 0 ? Math.sqrt(sum / cnt) : 0;
        }
        mono = out; monoRate = sr / step; peaks = pk;
    }

    // Lecture du fichier : la voie moderne, et l'ancienne si elle échoue (certains fournisseurs de fichiers sur iOS)
    function readFile(file) {
        function old() {
            return new Promise(function (ok, ko) {
                var fr = new FileReader();
                fr.onload = function () { ok(fr.result); };
                fr.onerror = function () { ko(fr.error || new Error('lecture impossible')); };
                fr.readAsArrayBuffer(file);
            });
        }
        if (!file.arrayBuffer) return old();
        return file.arrayBuffer().catch(function () { return old(); });
    }

    function load(file) { loadFrom(file.name, readFile(file), file.size); }

    // Depuis Dropbox : la fenêtre officielle de Dropbox donne un lien direct vers le fichier choisi, qu'on télécharge
    function fromDropbox() {
        ensure();
        if (!window.Dropbox || !window.Dropbox.choose) { err = 'Dropbox ne répond pas (pas de connexion ?)'; state = 3; return; }
        window.Dropbox.choose({
            linkType: 'direct', multiselect: false, folderselect: false,
            extensions: ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.aif', '.aiff', '.mp4'],
            success: function (files) {
                var f = files && files[0]; if (!f) return;
                loadFrom(f.name, fetch(f.link).then(function (res) {
                    if (!res.ok) throw new Error('téléchargement refusé par Dropbox (' + res.status + ')');
                    return res.arrayBuffer();
                }), f.bytes || 0);
            },
            cancel: function () { }
        });
    }

    function loadFrom(fileName, reading, size) {
        ensure(); stop();
        state = 1; name = fileName.replace(/\.[^.]+$/, '');
        reading.then(function (ab) {
            if (!ab || ab.byteLength === 0) throw new Error('fichier vide ou pas encore téléchargé sur l\'appareil (' + size + ' octets annoncés)');
            return new Promise(function (ok, ko) { ctx.decodeAudioData(ab, ok, function (e) { ko(new Error('format audio non reconnu' + (e && e.message ? ' : ' + e.message : ''))); }); });
        }).then(function (b) {
            buf = b; prepare(b); off = 0; la = 0; lb = 0; takes = []; voice = null; takesRev++; state = 2; gen++;
        }).catch(function (e) { err = String(e && e.message ? e.message : e); state = 3; });
    }

    function stop() {
        if (playing) off = pos();
        playing = false;
        if (src) { try { src.onended = null; src.stop(); } catch (e) { } src = null; }
        if (vsrc) { try { vsrc.stop(); } catch (e) { } vsrc = null; }
    }

    function play(from, a, b) {
        if (!buf) return;
        ensure(); stop();
        var s = ctx.createBufferSource();
        s.buffer = buf; s.connect(ctx.destination);
        la = a; lb = b;
        if (b > a) { s.loop = true; s.loopStart = a; s.loopEnd = b; if (from < a || from >= b) from = a; }
        from = Math.max(0, Math.min(from, buf.duration - 0.01));
        s.onended = function () { if (src === s) { if (rec) recStop(); playing = false; src = null; off = 0; } };
        // L'instru et la piste voix partent au même instant, pour rester calées (boucles comprises)
        var when = ctx.currentTime + 0.03;
        s.start(when, from);
        if (voice && takes.length) {
            var v = ctx.createBufferSource();
            v.buffer = voice; v.connect(ctx.destination);
            if (b > a) { v.loop = true; v.loopStart = a; v.loopEnd = b; }
            v.start(when, from); vsrc = v;
        }
        src = s; t0 = when; off = from; playing = true;
    }

    // --- La voix : des passages enregistrés au micro, posés dans une piste de la longueur du morceau ---
    var voice = null, vsrc = null, takes = [], takeSeq = 0, takesRev = 0, calMs = 0, rec = null, recErr = '';
    var TPK = 300;
    try { calMs = parseInt(localStorage.getItem('bookl.cal') || '0', 10) || 0; } catch (e) { }
    function shift() { return buf ? Math.round(calMs * buf.sampleRate / 1000) : 0; }
    function take(id) { for (var i = 0; i < takes.length; i++) if (takes[i].id === id) return takes[i]; return null; }

    // Refait la piste voix à partir des passages. Calage positif = la voix est avancée.
    function renderVoice() {
        if (!buf) return;
        if (!voice || voice.length !== buf.length) voice = new AudioBuffer({ length: buf.length, numberOfChannels: 1, sampleRate: buf.sampleRate });
        var d = voice.getChannelData(0); d.fill(0);
        var sh = shift(), fade = Math.max(1, Math.round(buf.sampleRate * 0.005));
        takes.forEach(function (t) {
            if (t.muted) return;
            var n = t.to - t.from;
            for (var i = 0; i < n; i++) {
                var p = t.start - sh + t.from + i;
                if (p < 0) continue; if (p >= d.length) break;
                var g = Math.min(1, (i + 1) / fade, (n - i) / fade);
                d[p] = d[p] * (1 - g) + t.data[t.from + i] * g;
            }
        });
        takesRev++;
        if (playing && !rec) play(pos(), la, lb);
    }

    // Hors enregistrement, la page se déclare « lecture seule » : un casque Bluetooth reste en stéréo, pas en mode appel
    function session(kind) { try { if (navigator.audioSession) navigator.audioSession.type = kind; } catch (e) { } }
    session('playback');

    // Le micro de l'appareil plutôt que celui du casque : un casque Bluetooth dont on prend le micro passe en mode appel
    // (son mono, de mauvaise qualité). On demande d'abord le micro par défaut, puis on change si ce n'est pas le bon.
    var micLabel = '';
    // Micro de l'appareil : reconnu à son nom. Tout le reste (Bose, AirPods, casque…) est pris pour un casque.
    var OWN = /ipad|iphone|ipod|macbook|built-?in|intégré|integre|internal|interne|microphone array|réseau de microphones/i;
    function openMic() {
        var base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
        function ask(id) { var c = {}; for (var k in base) c[k] = base[k]; if (id) c.deviceId = { exact: id }; return navigator.mediaDevices.getUserMedia({ audio: c }); }
        function label(s) { var tr = s.getAudioTracks()[0]; return tr ? tr.label || '' : ''; }
        function own() {
            if (!navigator.mediaDevices.enumerateDevices) return Promise.resolve(null);
            return navigator.mediaDevices.enumerateDevices().then(function (list) {
                return list.filter(function (d) { return d.kind === 'audioinput' && d.label && OWN.test(d.label); })[0] || null;
            }).catch(function () { return null; });
        }
        // Si l'autorisation est déjà donnée, les noms sont connus : on demande directement le micro de l'appareil,
        // sans jamais ouvrir celui du casque. Sinon on ouvre le micro par défaut, puis on change si besoin.
        return own().then(function (d) {
            if (d) return ask(d.deviceId).catch(function () { return ask(null); });
            return ask(null).then(function (s) {
                if (OWN.test(label(s))) return s;
                return own().then(function (d2) {
                    if (!d2) return s;
                    s.getTracks().forEach(function (t) { t.stop(); });
                    // Si l'appareil refuse ce micro précis, on reprend celui par défaut plutôt que d'échouer
                    return ask(d2.deviceId).catch(function () { return ask(null); });
                });
            });
        }).then(function (s) {
            micLabel = label(s) || 'nom inconnu';
            // Pour comprendre ce que l'appareil propose : la liste des micros qu'il annonce
            return navigator.mediaDevices.enumerateDevices().then(function (list) {
                var names = list.filter(function (d) { return d.kind === 'audioinput'; }).map(function (d) { return d.label || '?'; });
                if (names.length) micLabel += ' — micros vus : ' + names.join(', ');
                return s;
            }).catch(function () { return s; });
        });
    }
    function recStart() {
        recErr = '';
        if (!buf || rec) return;
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { recErr = 'Le micro n\'est pas disponible ici (il faut une adresse en https).'; takesRev++; return; }
        ensure();
        session('play-and-record');
        openMic().then(function (stream) {
            var from = pos(); if (buf.duration - from < 1) from = 0;
            var sn = ctx.createMediaStreamSource(stream), node = ctx.createScriptProcessor(4096, 1, 1), mute = ctx.createGain();
            mute.gain.value = 0; sn.connect(node); node.connect(mute); mute.connect(ctx.destination);
            var tr = stream.getAudioTracks()[0], st = tr && tr.getSettings ? tr.getSettings() : {};
            var r = { stream: stream, sn: sn, node: node, mute: mute, chunks: [], n: 0, first: -1,
                lat: (ctx.outputLatency || 0) + (ctx.baseLatency || 0) + (st.latency || 0) };
            node.onaudioprocess = function (e) {
                if (rec !== r) return;
                var inp = e.inputBuffer.getChannelData(0);
                // Ce bloc vient d'être capté : son premier échantillon date d'une durée de bloc
                if (r.first < 0) r.first = ctx.currentTime - inp.length / ctx.sampleRate;
                r.chunks.push(new Float32Array(inp)); r.n += inp.length;
            };
            rec = r; play(from, 0, 0);
            r.off0 = off; r.t00 = t0; takesRev++;
        }).catch(function (e) { session('playback'); recErr = 'Micro refusé ou indisponible (' + (e && e.name ? e.name : e) + ')'; takesRev++; });
    }

    function recStop() {
        var r = rec; if (!r) return; rec = null;
        stop();
        try { r.node.onaudioprocess = null; r.sn.disconnect(); r.node.disconnect(); r.mute.disconnect(); r.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { }
        var rate = ctx.sampleRate;
        session('playback');
        // On repart d'une sortie son neuve : sur iPad, c'est ce qui fait quitter le mode appel au casque
        try { ctx.close(); } catch (e) { }
        ctx = null;
        off = Math.max(0, r.off0 || 0);
        if (r.first < 0 || r.n < rate * 0.3) { recErr = 'Rien n\'a été enregistré.'; takesRev++; return; }
        var data = new Float32Array(r.n), o = 0;
        r.chunks.forEach(function (c) { data.set(c, o); o += c.length; });
        var sr = buf.sampleRate;
        // Le micro n'enregistre pas toujours à la fréquence du morceau (casque en mode appel) : on ramène la prise à celle du morceau
        if (rate !== sr) {
            var m = Math.max(1, Math.round(data.length * sr / rate)), res = new Float32Array(m), q = rate / sr;
            for (var j = 0; j < m; j++) { var x = j * q, x0 = Math.floor(x), x1 = Math.min(data.length - 1, x0 + 1), fr = x - x0; res[j] = data[x0] * (1 - fr) + data[x1] * fr; }
            data = res;
        }
        // Place dans le morceau du premier échantillon : ce qu'on entendait au moment où il a été capté
        var start = Math.round((r.off0 + (r.first - r.t00) - r.lat) * sr) + shift();
        var pk = new Float32Array(TPK), per = Math.max(1, Math.floor(data.length / TPK));
        for (var k = 0; k < TPK; k++) {
            var sum = 0, cnt = 0;
            for (var g = k * per; g < Math.min(data.length, k * per + per); g += 2) { sum += data[g] * data[g]; cnt++; }
            pk[k] = cnt ? Math.sqrt(sum / cnt) : 0;
        }
        // Ce qui a été capté avant que l'instru ne parte est gardé, mais écarté (on le retrouve en étirant)
        var from = Math.max(0, Math.min(data.length - 1, Math.round(r.off0 * sr) - (start - shift())));
        takes.push({ id: ++takeSeq, data: data, start: start, from: from, to: data.length, muted: false, pk: pk, lat: r.lat });
        renderVoice();
    }

    function pos() {
        if (!playing || !ctx) return off;
        var t = off + Math.max(0, ctx.currentTime - t0);
        if (lb > la && t >= lb) t = la + (t - la) % (lb - la);
        return buf ? Math.min(t, buf.duration) : t;
    }

    window.addEventListener('DOMContentLoaded', function () { hook(); });
    function hook() {
        var i = document.getElementById('file');
        if (!i || i.dataset.hooked) return;
        i.dataset.hooked = '1';
        // On ne vide pas le champ juste après le choix : sur iPad, un fichier venu de Dropbox ou d'iCloud
        // est une copie temporaire liée au champ, et la vider coupe la lecture en cours. On le vide avant le choix suivant.
        i.addEventListener('click', function () { i.value = ''; });
        i.addEventListener('change', function () { if (i.files && i.files[0]) load(i.files[0]); });
        var d = document.getElementById('dbx'); if (d) d.addEventListener('click', fromDropbox);
    }
    hook();

    return {
        state: function () { return state; },
        gen: function () { return gen; },
        name: function () { return name; },
        error: function () { return err; },
        rate: function () { return buf ? buf.sampleRate : 0; },
        frames: function () { return buf ? buf.length : 0; },
        monoLen: function () { return mono ? mono.length : 0; },
        monoRate: function () { return monoRate; },
        mono: function (i) { return mono[i]; },
        peak: function (i) { return peaks[i]; },
        play: function (f, a, b) { if (rec) recStop(); play(f, a, b); },
        stop: function () { if (rec) recStop(); else stop(); },
        seek: function (t) { if (rec) return; if (playing) play(t, la, lb); else off = t; },
        rec: recStart,
        recStop: recStop,
        recording: function () { return !!rec; },
        recError: function () { return recErr; },
        recMic: function () { return micLabel; },
        recLatency: function () { var t = takes[takes.length - 1]; return t ? Math.round(t.lat * 1000) : -1; },
        cal: function () { return calMs; },
        setCal: function (ms) { calMs = Math.max(-1000, Math.min(1000, Math.round(ms))); try { localStorage.setItem('bookl.cal', String(calMs)); } catch (e) { } renderVoice(); },
        takesRev: function () { return takesRev; },
        takeCount: function () { return takes.length; },
        takeId: function (i) { return takes[i].id; },
        takeMuted: function (i) { return takes[i].muted; },
        takeFull0: function (i) { return (takes[i].start - shift()) / buf.sampleRate; },
        takeFull1: function (i) { return (takes[i].start - shift() + takes[i].data.length) / buf.sampleRate; },
        takeCur0: function (i) { return (takes[i].start - shift() + takes[i].from) / buf.sampleRate; },
        takeCur1: function (i) { return (takes[i].start - shift() + takes[i].to) / buf.sampleRate; },
        takePeak: function (i, k) { return takes[i].pk[k]; },
        takePeaks: function () { return TPK; },
        takeTrim: function (id, end, sec) {
            var t = take(id); if (!t) return;
            var f = Math.round(sec * buf.sampleRate) - (t.start - shift()), min = Math.round(buf.sampleRate * 0.25);
            if (end) t.to = Math.max(t.from + min, Math.min(t.data.length, f)); else t.from = Math.max(0, Math.min(t.to - min, f));
            renderVoice();
        },
        takeMove: function (id, d) { var t = take(id); if (!t) return; t.start += Math.round(d * buf.sampleRate); renderVoice(); },
        takeMute: function (id) { var t = take(id); if (!t) return; t.muted = !t.muted; renderVoice(); },
        takeDelete: function (id) { takes = takes.filter(function (t) { return t.id !== id; }); renderVoice(); },
        clearLoop: function () { la = 0; lb = 0; },
        pos: pos,
        playing: function () { return playing; },
        now: function () { return performance.now(); },
        touches: function () { return tc; },
        pinchZoom: function () { var z = zf; zf = 1; return z; },
        pinchPan: function () { var p = pan; pan = 0; return p; },
        pinchX: function () { return px; },
        pinchLive: function () { return live; },
        pinchId: function () { return pid; },
        pinchY: function () { return py; },
        ready: function () { var l = document.getElementById('load'); if (l) l.remove(); }
    };
})();
