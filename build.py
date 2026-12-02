import json,re,base64
from pathlib import Path
src=Path('src')
editor=(src/'editor.html').read_text()
rigs=re.search(r'<script id="rigs" type="application/json">(.*?)</script>',editor,re.S)[1]
data={'/':['text/html; charset=utf-8',(src/'studio.html').read_text().replace('data-editor="editor.html"','data-editor="/editor"').replace('src="parts-import.js','src="/parts-import.js').replace('src="studio.js?v=parts-import-1" data-assets="./" data-api="https://cutout-studio-api.markplaga.chatgpt.site"','src="/studio.js?v=parts-import-1"')],'/studio.js':['application/javascript',(src/'studio.js').read_text()],'/editor':['text/html; charset=utf-8',editor.replace(rigs,'[]').replace("JSON.parse($('rigs').textContent)","await (await fetch('/rigs.json')).json()").replace('<script>','<script type="module">')],'/rigs.json':['application/json',rigs],'/forest.jpg':['image/jpeg',base64.b64encode((src/'forest.jpg').read_bytes()).decode(),True]}
data['/parts-import.js']=['application/javascript',(src/'parts-import.js').read_text()]
data['/help.html']=['text/html; charset=utf-8',Path('help.html').read_text()]
out=Path('dist/server');out.mkdir(parents=True,exist_ok=True);(out/'index.js').write_text('const FILES='+json.dumps(data)+';\n'+(src/'worker.js').read_text())
mp=Path('dist/.openai');mp.mkdir(exist_ok=True);(mp/'hosting.json').write_bytes(Path('.openai/hosting.json').read_bytes())
