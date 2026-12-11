# Builds the site's index.html: the whole game in one file, from index-dev.html (the multi-file page) and the files it
# uses: every local script, module, style, model, song and picture goes inside it. (The map, textures and sound effects
# still come from the asset site.) Run it after changing any of the game's files:
#     python3 tools/build_one_file.py . index.html
import base64, json, re, sys
SRC = sys.argv[1]; OUT = sys.argv[2]
rd = lambda p: open(f'{SRC}/{p}', encoding='utf-8').read()
b64 = lambda p: base64.b64encode(open(f'{SRC}/{p}', 'rb').read()).decode()
def rep(s, a, b, n=1):
    assert s.count(a) == n, (a[:80], s.count(a)); return s.replace(a, b)
LOCAL_MODULES = ['mech-suit.js', 'spider-morph.js', 'lobby-buddy.js', 'computer-buddy.js', 'experiment-9000.js', 'tripod-outside.js']
def bare(js):   # './x.js' imports -> 'gilla/x.js' (resolved through the import map, so they work from inside one file)
    for m in LOCAL_MODULES: js = js.replace(f"from './{m}'", f"from 'gilla/{m}'")
    assert "from './" not in js, 'a relative import was left'
    return js
gf = lambda p: f"__gf('{p}')"
# the code, with its own files pointed at what's inside the page
game = bare(rd('game.js'))
game = rep(game, "new GLTFLoader().loadAsync('uploads/tripod_port_from_gmoddownload.glb')", "new GLTFLoader().loadAsync(" + gf('uploads/tripod_port_from_gmoddownload.glb') + ")")
game = rep(game, "new GLTFLoader().loadAsync('huggy-wuggy-rig.glb')", "new GLTFLoader().loadAsync(" + gf('huggy-wuggy-rig.glb') + ")")
game = rep(game, "new Audio('audio/run-rabbit-run-slowed.mp3')", "new Audio(" + gf('audio/run-rabbit-run-slowed.mp3') + ")")
game = rep(game, "experiment9000PortraitImage.src = './images/experiment-9000-talk.jpg'", "experiment9000PortraitImage.src = " + gf('images/experiment-9000-talk.jpg'))
boot = rep(rd('boot.js'), "new Audio('audio/loading-screen-theme.mp3')", "new Audio(" + gf('audio/loading-screen-theme.mp3') + ")")
mods = {m: bare(rd(m)) for m in LOCAL_MODULES}
mods['spider-morph.js'] = rep(mods['spider-morph.js'], "const SOURCE = 'models/gilla-spider.glb';", "const SOURCE = " + gf('models/gilla-spider.glb') + ";")
mods['lobby-buddy.js'] = rep(mods['lobby-buddy.js'], "'./images/experiment-9000-face.jpg'", gf('images/experiment-9000-face.jpg'))
for name, js in [('game.js', game), ('boot.js', boot)] + list(mods.items()):
    assert '</script' not in js.lower() and '<!--' not in js, name
jsdata = lambda js: 'data:text/javascript;base64,' + base64.b64encode(js.encode()).decode()
imports = {
    'three': jsdata(rd('vendor/three.module.js')),
    'three-mesh-bvh': jsdata(rd('vendor/three-mesh-bvh.js')),
    'three/addons/objects/Reflector.js': jsdata(rd('vendor/Reflector.js')),
    'three/addons/loaders/GLTFLoader.js': 'https://esm.sh/three@0.170.0/examples/jsm/loaders/GLTFLoader.js?external=three',
    'three/addons/utils/SkeletonUtils.js': 'https://esm.sh/three@0.170.0/examples/jsm/utils/SkeletonUtils.js?external=three',
    **{f'gilla/{m}': jsdata(js) for m, js in mods.items()},
}
# the files, as base64 blocks the page turns into blob addresses the first time each is asked for
EARLY = [('audio/loading-screen-theme.mp3', 'audio/mpeg')]   # (the loading music plays while the page is still reading)
LATE = [('images/experiment-9000-face.jpg', 'image/jpeg'), ('images/experiment-9000-talk.jpg', 'image/jpeg'), ('audio/run-rabbit-run-slowed.mp3', 'audio/mpeg'),
        ('models/gilla-spider.glb', 'model/gltf-binary'), ('uploads/tripod_port_from_gmoddownload.glb', 'model/gltf-binary'), ('huggy-wuggy-rig.glb', 'model/gltf-binary')]
block = lambda p, t: f'<script type="application/octet-stream" id="gf:{p}" data-type="{t}">{b64(p)}</script>\n'
GF = """<script>
// One-file Gilla: the game's own files are in this page (the base64 blocks); __gf(path) turns one into an address the
// first time it's asked for (and frees the text).
window.__gf = (() => {
  const made = {};
  return path => {
    if (made[path]) return made[path];
    const el = document.getElementById('gf:' + path); if (!el) { console.warn('one-file Gilla: missing', path); return path; }
    const s = atob(el.textContent.trim()), bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    el.textContent = '';
    return (made[path] = URL.createObjectURL(new Blob([bytes], { type: el.dataset.type })));
  };
})();
</script>
"""
html = rd('index-dev.html')
html = rep(html, '<link rel="stylesheet" href="style.css">', '<style>\n' + rd('style.css') + '\n</style>')
html = re.sub(r'<script type="importmap">.*?</script>', lambda m: '<script type="importmap">\n' + json.dumps({'imports': imports}) + '\n</script>', html, flags=re.S)
html = rep(html, 'src="images/loading-screen-background.jpg"', 'src="data:image/jpeg;base64,' + b64('images/loading-screen-background.jpg') + '"')
html = rep(html, '<script src="config.js"></script>\n<script src="net-shim.js"></script>\n<script src="boot.js"></script>\n<script type="module" src="game.js"></script>',
    GF + ''.join(block(p, t) for p, t in EARLY)
    + '<script>\n' + rd('config.js') + '\n</script>\n<script>\n' + rd('net-shim.js') + '\n</script>\n<script>\n' + boot + '\n</script>\n'
    + '<script type="module">\n' + game + '\n</script>\n'
    + ''.join(block(p, t) for p, t in LATE))
html = rep(html, '<title>Gilla WebXR</title>', '<title>Gilla WebXR</title>\n  <!-- One file: the whole game (built from Spaghettimustache/Gilla-vercel). The map and sounds still load from the asset site. -->')
open(OUT, 'w', encoding='utf-8').write(html)
left = [m for m in re.findall(r'''(?:src|href)=["']([^"'#]+)["']''', html) if not m.startswith(('data:', 'http', 'blob:'))]
print('written', OUT, round(len(html.encode()) / 1e6, 1), 'MB | local src/href left:', left)
