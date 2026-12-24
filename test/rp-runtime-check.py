"""Public language contract: positive programs, isolation and rejected programs."""
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
from rp_language import compile_language, LanguageError, Frontend
from rp_schema import language_schema


def fixture():return json.loads((ROOT/'examples/rp-language/runtime-inventory.json').read_text())
def node(spec,nid):
    def walk(n):
        if n.get('id')==nid:return n
        for c in n.get('children',[])+[s['root'] for s in n.get('states',[])]+([n['template']] if 'template' in n else []):
            found=walk(c)
            if found:return found
    return walk(spec['pages'][0]['root'])
checks=0

def check(name,run):
    global checks
    run();checks+=1;print('PASS',name)

def reject(name,mutate,code):
    def run():
        spec=fixture();mutate(spec)
        try:compile_language(spec)
        except LanguageError as error:
            assert error.diagnostic['code']==code,(name,error.diagnostic)
            assert error.diagnostic['pointer'].startswith('/')
        else:raise AssertionError(name+' was accepted')
    check(name,run)

for p in sorted((ROOT/'examples/rp-language').glob('*.json')):
    def program(p=p):
        source=json.loads(p.read_text());_,ir=compile_language(source)
        assert ir['irVersion']==2 and ir==compile_language(source)[1]
    check('deterministic '+p.name,program)

def set_text(nid,value):return lambda s:node(s,nid).__setitem__('text',value)
def set_action(nid,key,value):return lambda s:node(s,nid)['on']['click'][0].__setitem__(key,value)
for name,mutate,code in [
 ('row scope escape',set_text('status',{'item':'title'}),'E_ROW_SCOPE'),
 ('unknown row field',set_text('quantity',{'fn':'text','args':[{'item':'typo'}]}),'E_DATA_FIELD'),
 ('no implicit numeric text',set_text('quantity',{'item':'qty'}),'E_TYPE'),
 ('unknown runtime function',set_text('counter',{'fn':'eval','args':['code']}),'E_FUNCTION'),
 ('invalid function arity',set_text('counter',{'fn':'concat','args':['one']}),'E_ARGUMENT'),
 ('mixed arithmetic',set_action('increment','value',{'op':'+','left':{'variable':'count'},'right':'1'}),'E_TYPE'),
 ('division zero',set_action('increment','value',{'op':'/','left':1,'right':0}),'E_DIVISION_ZERO'),
 ('unknown operator',set_action('increment','value',{'op':'**','left':1,'right':2}),'E_OPERATOR'),
 ('immutable row identity',set_action('update','set',{'id':'other'}),'E_DATA_KEY'),
 ('unknown update column',set_action('update','set',{'wrong':1}),'E_PROPERTY'),
 ('predicate type',set_action('delete','where','anything'),'E_TYPE'),
 ('sort column',set_action('sort','column','wrong'),'E_DATA_FIELD'),
 ('pagination value',set_action('next','page',0),'E_PAGE'),
 ('data target type',set_action('delete','target',{'ref':'status'}),'E_TARGET_TYPE'),
 ('private row widget',set_text('status',{'widget':{'ref':'inventoryRuntime/items/item/title'}}),'E_ROW_SCOPE'),
 ('invalid page size',lambda s:node(s,'items').__setitem__('pageSize',-1),'E_SIZE'),
 ('repeater x requires number',lambda s:node(s,'items').__setitem__('x','fill'),'E_TYPE'),
 ('repeater change event',lambda s:node(s,'items').__setitem__('on',{'change':[{'type':'wait','ms':1}]}),'E_EVENT'),
 ('complete added row',lambda s:node(s,'add')['on']['click']['cases'][0]['actions'][0]['rows'][0].pop('title'),'E_FIELD_MISSING'),
 ('row dynamic panel unsupported',lambda s:node(s,'items').__setitem__('template',{'type':'dynamic-panel','id':'panel','states':[{'id':'active','root':{'type':'box','id':'panelBox'}}]}),'E_ROW_CONTAINER'),
 ('nested repeater unsupported',lambda s:node(s,'items').__setitem__('template',{'type':'repeater','id':'nested','dataset':'items','key':'id','template':{'type':'label','id':'title','text':'x'}}),'E_ROW_CONTAINER'),
 ('duplicate initial key',lambda s:s['datasets']['items']['rows'][1].__setitem__('id','1'),'E_DATA_KEY'),
]:reject(name,mutate,code)

for key in ('variable','fn','op'):reject('malformed '+key,set_text('counter',{key:[]}),'E_TYPE')

def cycle(s):
    node(s,'counter')['text']={'widget':{'ref':'status'}};node(s,'status')['text']={'widget':{'ref':'counter'}}
reject('binding cycle',cycle,'E_BINDING_CYCLE')

def cross_record(s):
    rep=copy.deepcopy(node(s,'items'))
    s['pages'][0]['root']['children']=[{'type':'dynamic-panel','id':'outer','w':800,'h':250,'states':[{'id':'editing','root':rep}]},{'type':'button','id':'outside','text':'delete','on':{'click':[{'type':'data-delete','target':{'ref':'inventoryRuntime/outer/editing/items'},'where':True}]}}]
reject('cross-record data action',cross_record,'E_DATA_SCOPE')


def values():
    source=fixture();lowered,ir=compile_language(source)
    counter=next(n for n in lowered['pages'][0]['root']['children'] if n.get('name')=='txt-counter' or n.get('name','').startswith('txt-counter-'))
    assert counter['text']=='操作计数：0' and counter['w']=='fill'
    assert any(ix['trigger']=='inp-newTitle' or ix['trigger'].startswith('inp-newTitle-') for ix in lowered['pages'][0]['interactions'])
check('initial bound geometry and input refresh',values)

def conversions():
    for value, expected in [(12,'12'), ('12','12'), ('abc','NaN'), ('NaN','NaN'), ('0x10','16'), ('  ','0'), ('1_0','NaN'), ('+1.5','1.5'), ('1e2','100')]:
        source=fixture();node(source,'counter')['text']={'fn':'text','args':[{'fn':'number','args':[value]}]}
        lowered,_=compile_language(source)
        counter=next(n for n in lowered['pages'][0]['root']['children'] if n.get('name')=='txt-counter' or n.get('name','').startswith('txt-counter-'))
        assert counter['text']==expected,(value,counter['text'])
check('initial number conversion accepts number and text',conversions)

def component_runtime():
    source=fixture()
    source['components']={'Caption':{'params':{'prefix':'text','step':'number'},'root':{
        'type':'label','id':'caption','text':{'fn':'concat','args':[{'$':'prefix'},
        {'fn':'text','args':[{'op':'+','left':{'variable':'count'},'right':{'$':'step'}}]}]}}}}
    source['pages'][0]['root']['children'].append({'type':'use','id':'captionInstance',
        'component':'Caption','args':{'prefix':'计数：','step':2}})
    lowered,ir=compile_language(source)
    symbol=next(s for s in ir['symbols'] if s['id'].endswith('/captionInstance/caption'))
    caption=next(n for n in lowered['pages'][0]['root']['children'] if n.get('name')==symbol['name'])
    assert caption['text']=='计数：2'
    assert '"$"' not in json.dumps(ir['pages'])
check('component parameters inside runtime calls and arithmetic',component_runtime)

def topology():
    source=fixture();node(source,'status')['text']={'widget':{'ref':'counter'}}
    lowered,_=compile_language(source)
    status=next(n for n in lowered['pages'][0]['root']['children'] if n.get('name')=='txt-status' or n.get('name','').startswith('txt-status-'))
    assert status['text']=='操作计数：0'
check('forward binding topology',topology)

def identity():
    source=fixture();full=compile_language(source)[1];source['datasets']['items']['rows']=[];empty=compile_language(source)[1]
    assert [s['id'] for s in full['symbols']]==[s['id'] for s in empty['symbols']]
check('empty data retains one stable row template',identity)

def metadata():
    source=fixture();before=compile_language(source)[1]['semanticHash'];source['$schema']='../../references/rp-language.schema.json'
    assert before==compile_language(source)[1]['semanticHash']
check('editor metadata has no semantic effect',metadata)
check('generated schema matches compiler vocabulary',lambda: (_ for _ in ()).throw(AssertionError()) if language_schema()!=json.loads((ROOT/'references/rp-language.schema.json').read_text()) else None)

cli=ROOT/'scripts/rp_language_cli.py'
p=subprocess.run([sys.executable,'-S',str(cli),'check','--spec',str(ROOT/'examples/rp-language/runtime-inventory.json')],capture_output=True,text=True)
check('check uses only standard library',lambda:json.loads(p.stdout)['ok'] if p.returncode==0 else (_ for _ in ()).throw(AssertionError(p.stderr)))
with tempfile.TemporaryDirectory() as temp:
    source=Path(temp)/'source.json'
    for label,text,code in [('syntax','{\n"language":,}','E_JSON_SYNTAX'),('duplicate','{"language":"rp/1","language":"rp/1"}','E_DUPLICATE_PROPERTY'),('nonfinite','{"value":NaN}','E_JSON_NUMBER')]:
        source.write_text(text)
        result=subprocess.run([sys.executable,str(cli),'check','--spec',str(source)],capture_output=True,text=True)
        issue=json.loads(result.stdout)['diagnostics'][0]
        assert result.returncode==1 and issue['code']==code
        if label=='syntax':assert issue['line']==2 and issue['column']>0
        checks+=1;print('PASS diagnostic',label)
    source.write_text(json.dumps(fixture()));out=Path(temp)/'formatted.json'
    args=[sys.executable,str(cli),'format','--spec',str(source),'--out',str(out)]
    result=subprocess.run(args,capture_output=True,text=True);assert result.returncode==0,result.stderr
    assert compile_language(json.loads(source.read_text()))[1]==compile_language(json.loads(out.read_text()))[1]
    assert subprocess.run(args,capture_output=True).returncode==1
    checks+=1;print('PASS formatter preserves meaning and refuses overwrite')

    gestures = ROOT / 'examples/rp-language/native-gestures.rp1'
    steps_file = Path(temp) / 'steps.json'
    simulate = [sys.executable, str(cli), 'simulate', '--spec', str(gestures), '--steps', str(steps_file)]
    steps_file.write_text(json.dumps([
        {'target': 'start'}, {'advanceMs': 450},
        {'target': 'horizontal', 'event': 'drag', 'dx': 12.5, 'dy': 9},
        {'trigger': 'vertical', 'event': 'OnDrag', 'dy': -3},
    ]))
    final = json.loads(subprocess.check_output(simulate))['final']
    assert final['panels']['panel-carousel'] == 'second'
    assert final['widgets']['panel-horizontal']['dx'] == 12.5
    assert final['widgets']['panel-vertical']['dy'] == -3
    for step, key in [
        ({'advanceMs': -1}, 'advanceMs'), ({'advanceMs': True}, 'advanceMs'),
        ({'advanceMs': 0, 'target': 'start'}, 'target'),
        ({'target': 'horizontal', 'event': 'drag', 'dx': '12'}, 'dx'),
        ({'target': 'start', 'dx': 2}, 'dx'),
    ]:
        steps_file.write_text(json.dumps([step]))
        proc = subprocess.run(simulate, capture_output=True)
        assert proc.returncode == 1 and json.loads(proc.stdout)['diagnostics'][0]['pointer'] == '/steps/0/' + key
    checks += 1; print('PASS CLI simulates clock and drag steps and identifies invalid fields')

    report = Path(temp) / 'diagnostics.json'
    source.write_text(json.dumps({'language': 'rp/1', 'target': 11}))
    diagnose = [sys.executable, str(cli), 'diagnose', '--spec', str(source), '--out', str(report)]
    proc = subprocess.run(diagnose, capture_output=True)
    assert proc.returncode == 1 and json.loads(proc.stdout) == {'ok': False, 'output': str(report.resolve())}
    assert json.loads(report.read_text())['diagnostics'][0]['code'] == 'E_TARGET_UNSUPPORTED'
    proc = subprocess.run(diagnose, capture_output=True)
    assert json.loads(proc.stdout)['diagnostics'][0]['code'] == 'E_OUTPUT_EXISTS'
    source.write_text('{\n"language": ,}')
    syntax_report = Path(temp) / 'syntax.json'
    proc = subprocess.run([*diagnose[:-1], str(syntax_report)], capture_output=True)
    issue = json.loads(syntax_report.read_text())['diagnostics'][0]
    assert proc.returncode == 1 and issue['code'] == 'E_JSON_SYNTAX' and issue['line'] == 2
    checks += 1; print('PASS CLI writes a failing diagnostic report and preserves existing outputs')

def spatial_and_bounded_motion():
    from rp_language import ReferenceRuntime, compile_language
    from rp_language_cli import read_source
    spec = read_source(ROOT / 'examples/rp-language/carousel-slider-captcha.rp1')
    rt = ReferenceRuntime(compile_language(spec))
    n = rt.resolve_trigger_name
    assert rt.panels[n('banner')]['current'] == 's1'
    assert rt.panels[n('indicator')]['current'] == 's1'
    rt.advance(3000)
    assert rt.panels[n('banner')]['current'] == 's2'
    assert rt.panels[n('indicator')]['current'] == 's2'
    rt.trigger('banner', 'swipeleft')
    assert rt.panels[n('banner')]['current'] == 's3'
    assert rt.panels[n('indicator')]['current'] == 's3'
    rt.trigger('banner', 'swiperight')
    assert rt.panels[n('banner')]['current'] == 's2'
    assert rt.panels[n('indicator')]['current'] == 's2'
    # Over-drag past right boundary of track (track right=400, thumb width=60 => max x=340)
    rt.trigger('thumb', 'drag', dx=500, dy=80)
    assert rt.eval_expr({'kind': 'widget', 'name': n('thumb'), 'accessor': 'right', 'valueType': 'number'}) == 400
    assert rt.eval_expr({'kind': 'widget', 'name': n('piece'), 'accessor': 'x', 'valueType': 'number'}) == 340
    assert rt.eval_expr({'kind': 'widget', 'name': n('piece'), 'accessor': 'y', 'valueType': 'number'}) == 310
    rt.trigger('thumb', 'dragdrop')
    assert rt.widgets[n('captcha_status')]['text'] == '验证失败'
    assert rt.eval_expr({'kind': 'widget', 'name': n('thumb'), 'accessor': 'x', 'valueType': 'number'}) == 40
    assert rt.eval_expr({'kind': 'widget', 'name': n('piece'), 'accessor': 'x', 'valueType': 'number'}) == 40
    rt.trigger('check_overlap', 'click')
    assert rt.widgets[n('overlap_status')]['text'] == '未重叠'
    # Drag within +/-2px of target.x (220 - 40 = 180; test dx=179 => x=219)
    rt.trigger('thumb', 'drag', dx=179, dy=0)
    assert rt.eval_expr({'kind': 'widget', 'name': n('piece'), 'accessor': 'x', 'valueType': 'number'}) == 219
    rt.trigger('thumb', 'dragdrop')
    assert rt.widgets[n('captcha_status')]['text'] == '验证成功'
    assert rt.eval_expr({'kind': 'widget', 'name': n('piece'), 'accessor': 'x', 'valueType': 'number'}) == 220
    rt.trigger('check_overlap', 'click')
    assert rt.widgets[n('overlap_status')]['text'] == '已重叠'
check('spatial accessors, bounded drag, tolerance snap and isOver runtime', spatial_and_bounded_motion)

def macro_carousel_slider_captcha_runtime():
    from rp_dsl import dsl_to_spec
    from rp_language import ReferenceRuntime, compile_language
    dsl = "\n".join([
        'rp/1 target=9 name="宏运行时验证" domain=web theme=enterprise-light',
        'page #home name="首页" canvas=[440,600]',
        '  box #root [440x600] layout=stack fill=#FFFFFF',
        '    carousel #hero_banner [400x150] x=20 y=20 slides=["s1","s2","s3"] interval=2000',
        '    slider-captcha #captcha [360x240] x=20 y=220 targetX=200 tolerance=2',
    ])
    rt = ReferenceRuntime(compile_language(dsl_to_spec(dsl)))
    n = rt.resolve_trigger_name
    assert rt.panels[n('hero_banner_panel')]['current'] == 's1'
    rt.advance(2000)
    assert rt.panels[n('hero_banner_panel')]['current'] == 's2'
    rt.trigger('hero_banner_panel', 'swipeleft')
    assert rt.panels[n('hero_banner_panel')]['current'] == 's3'
    rt.trigger('captcha_thumb', 'drag', dx=500, dy=0)
    assert rt.eval_expr({'kind': 'widget', 'name': n('captcha_thumb'), 'accessor': 'right', 'valueType': 'number'}) == 380
    rt.trigger('captcha_thumb', 'dragdrop')
    assert rt.widgets[n('captcha_status')]['text'] == '验证失败'
    assert rt.eval_expr({'kind': 'widget', 'name': n('captcha_thumb'), 'accessor': 'x', 'valueType': 'number'}) == 20
    # captcha container x=20, targetX=200 => target x=220; test dx=199 => snaps within tolerance=2 to 220
    rt.trigger('captcha_thumb', 'drag', dx=199, dy=0)
    rt.trigger('captcha_thumb', 'dragdrop')
    assert rt.widgets[n('captcha_status')]['text'] == '验证成功'
    assert rt.eval_expr({'kind': 'widget', 'name': n('captcha_piece'), 'accessor': 'x', 'valueType': 'number'}) == 220
check('carousel and slider-captcha macros run end-to-end in reference runtime', macro_carousel_slider_captcha_runtime)

print(json.dumps({'ok':True,'checks':checks}))
