// Proposer d'installer BOOKL comme une appli (icône, plein écran).
(function () {
    if ('serviceWorker' in navigator) window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () { }); });

    var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
    if (standalone) return;
    var KEY = 'bookl.install.dismissed';
    try { if (localStorage.getItem(KEY)) return; } catch (e) { }

    var bar = document.getElementById('inst'), txt = document.getElementById('inst-txt'), go = document.getElementById('inst-go'), no = document.getElementById('inst-no');
    if (!bar) return;
    function show(text, withButton) { txt.textContent = text; go.style.display = withButton ? '' : 'none'; bar.style.display = 'flex'; }
    function hide(forGood) { bar.style.display = 'none'; if (forGood) { try { localStorage.setItem(KEY, '1'); } catch (e) { } } }
    no.addEventListener('click', function () { hide(true); });

    // Chrome, Edge, Android : le navigateur fournit une vraie fenêtre d'installation
    var deferred = null;
    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; show('Installer BOOKL sur cet appareil ?', true); });
    go.addEventListener('click', function () { if (!deferred) return; deferred.prompt(); deferred = null; hide(false); });
    window.addEventListener('appinstalled', function () { hide(true); });

    // iPhone et iPad : Safari n'a pas de fenêtre d'installation, on explique le geste
    var ua = navigator.userAgent;
    var ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    // (dans Chrome sur iPad, le bouton Partager est au bout de la barre d'adresse)
    var chrome = /CriOS|EdgiOS|FxiOS/.test(ua);
    if (ios) show(chrome
        ? 'Pour installer BOOKL : touche le bouton Partager (carré avec une flèche, au bout de la barre d\u2019adresse), puis « Ajouter à l\u2019écran d\u2019accueil ».'
        : 'Pour installer BOOKL : touche le bouton Partager de Safari, puis « Sur l\u2019écran d\u2019accueil ».', false);
})();