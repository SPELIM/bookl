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
            buf = b; prepare(b); off = 0; la = 0; lb = 0; state = 2; gen++;
        }).catch(function (e) { err = String(e && e.message ? e.message : e); state = 3; });
    }

    function stop() {
        if (playing) off = pos();
        playing = false;
        if (src) { try { src.onended = null; src.stop(); } catch (e) { } src = null; }
    }

    function play(from, a, b) {
        if (!buf) return;
        ensure(); stop();
        var s = ctx.createBufferSource();
        s.buffer = buf; s.connect(ctx.destination);
        la = a; lb = b;
        if (b > a) { s.loop = true; s.loopStart = a; s.loopEnd = b; if (from < a || from >= b) from = a; }
        from = Math.max(0, Math.min(from, buf.duration - 0.01));
        s.onended = function () { if (src === s) { playing = false; src = null; off = 0; } };
        s.start(0, from);
        src = s; t0 = ctx.currentTime; off = from; playing = true;
    }

    function pos() {
        if (!playing || !ctx) return off;
        var t = off + (ctx.currentTime - t0);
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
        play: play,
        stop: stop,
        seek: function (t) { if (playing) play(t, la, lb); else off = t; },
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
