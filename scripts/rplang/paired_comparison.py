"""Build two native visual encodings from the same comparative facts.

The paired view emphasizes level. The diverging view emphasizes signed
change: a separate origin, scale, marks, reading question and explanation.
The data is authored once. Both views remain labels, rectangles and Axure
panel state actions; this is not an embedded bitmap or an entire UI preset.
"""
from decimal import Decimal, ROUND_HALF_UP
import json
import math
from pathlib import Path
import re

from .core import fail, fields, ptr

COMPARISON_CONTRACT = json.loads(Path(__file__).with_name("comparison-contract.json").read_text(encoding="utf-8"))
ID = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,23}$")
GHOST = "#00000000"
ZH = {
    "pair": "两组实测", "change": "变化幅度", "origin": "同一起点与量程",
    "above": "上 {baseline}    /    下 {alternative}",
    "better": "改善", "worse": "变差", "same": "未变", "up": "上升", "down": "下降",
    "best": "最大改善", "low": "越低越好", "high": "越高越好",
    "n": "{count} 组测量", "tally": "{wins} 项改善  /  {losses} 项变差",
    "pair_button": "两组实测", "change_button": "查看差值", "view": "查看 {}",
}
EN = {
    "pair": "Paired readings", "change": "Change from baseline", "origin": "Common zero and scale",
    "above": "Top: {baseline}    /    Bottom: {alternative}",
    "better": "Better", "worse": "Worse", "same": "No change", "up": "Up", "down": "Down",
    "best": "Top gain", "low": "Lower is better", "high": "Higher is better",
    "n": "{count} matched pairs", "tally": "{wins} improved  /  {losses} worsened",
    "pair_button": "Paired readings", "change_button": "Show change", "view": "View {}",
}


def _read(raw, path):
    fields(raw, set(COMPARISON_CONTRACT["properties"]), path)

    def text(obj, name, limit, parent):
        v = obj.get(name)
        # The measurements are literal facts. They are never expressions or DSL.
        if not isinstance(v, str) or not v or v != v.strip() or len(v) > limit or any(ch in v for ch in ("\n", "\r", "\t")) or v.startswith(("=", "[[", "\\=")):
            fail("E_COMPARISON", ptr(parent,name), f"Use literal text, 1–{limit} characters")
        return v
    ident = text(raw,"id",24,path)
    if not ID.fullmatch(ident):
        fail("E_COMPARISON",ptr(path,"id"),"Use a short ASCII identifier")
    top = {key:text(raw,key,limit,path) for key,limit in [("metric",28),("unit",8),("baselineLabel",12),("alternativeLabel",12)]}
    if top["baselineLabel"] == top["alternativeLabel"]:
        fail("E_COMPARISON",path,"Use distinct names for the two series")
    prefer=raw.get("prefer")
    if prefer not in ("lower","higher","neither"):
        fail("E_COMPARISON",ptr(path,"prefer"),"Specify lower, higher, or neither; do not infer that an increase is good")
    first=raw.get("initialView","paired")
    if first not in ("paired","difference"):
        fail("E_COMPARISON",ptr(path,"initialView"),"Choose paired or difference")
    locale=raw.get("locale")
    if locale not in (None,"en","zh-CN"):
        fail("E_COMPARISON",ptr(path,"locale"),"Choose en or zh-CN")
    inputs=raw.get("rows")
    if not isinstance(inputs,list) or not 2 <= len(inputs) <= 8:
        fail("E_COMPARISON",ptr(path,"rows"),"Use 2–8 paired measurements")
    rows=[]
    names=set()
    for i,row in enumerate(inputs):
        at=ptr(ptr(path,"rows"),i)
        fields(row,{"id","label","baseline","alternative"},at)
        rid=text(row,"id",24,at)
        if not ID.fullmatch(rid) or rid in names:
            fail("E_COMPARISON",ptr(at,"id"),"Each row needs a distinct short ASCII id")
        names.add(rid)
        nums=[]
        for k in ("baseline","alternative"):
            n=row.get(k)
            if type(n) not in (int,float) or not 0 <= n <= 1000000 or not math.isfinite(n):
                fail("E_COMPARISON",ptr(at,k),"Use a finite nonnegative number up to 1,000,000")
            decimal=Decimal(str(n))
            if decimal!=decimal.quantize(Decimal("0.001")):
                fail("E_COMPARISON",ptr(at,k),"Use at most three decimal places")
            nums.append(decimal)
        rows.append((rid,text(row,"label",22,at),*nums,nums[1]-nums[0]))
    if locale is None:
        locale="zh-CN" if re.search(r"[\u3400-\u9fff]",top["metric"]+top["baselineLabel"]+top["alternativeLabel"]) else "en"
    return ident,top,prefer,first,rows,ZH if locale=="zh-CN" else EN


def _format(n, signed=False):
    out=format(n.normalize(),"f")
    if Decimal(0)==n:
        return "0"
    return "+"+out if signed and n>0 else out


def _scale(n):
    if n==0:
        return Decimal(1)
    step=Decimal(10)**n.adjusted()
    return next(i*step for i in map(Decimal,("1","2","2.5","5","7.5","10")) if i*step>=n)


def _background(k,x,y,w,h,color,radius=0):
    return {"id":k,"name":k,"type":"box","layout":"stack","x":x,"y":y,"w":w,"h":h,"fill":color,
            "strokeWidth":0,**({"radius":radius} if radius else {})}


def _label(k, text, x,y,w,h,size,color,weight=400,font=None,align="left"):
    return {"id":k,"name":k,"type":"label","text":text,"x":x,"y":y,"w":w,"h":h,"fontSize":size,"color":color,
            "fontWeight":weight,"wrap":True,"align":align,**({"fontFamily":font} if font else {})}


def _stack(key,w,h,children,c=GHOST):
    return {"id":key,"name":key,"type":"box","layout":"stack","w":w,"h":h,"children":children,"fill":c}


def build_paired_comparison(raw, width, c, path, occupied):
    ident, top, prefer, first, rows, words = _read(raw,path)
    issued=set(occupied)
    def key(suffix):
        return ident+"_"+suffix
    wide=width>=720
    inset=28 if wide else 12
    caption = 164 if wide else 0
    label_space = 99 if wide else 91
    left=inset+caption
    track=width-left-inset-label_space
    row_height=80 if wide else 116
    panel_header=121 if wide else 153
    panel_height=panel_header+row_height*len(rows)+24
    center=left+track//2
    diag_scale=_scale(max(max(a,b) for _,_,a,b,_ in rows))
    delta_scale=_scale(max(abs(d) for _,_,_,_,d in rows))
    def improves(d):
        return (prefer=="lower" and d<0) or (prefer=="higher" and d>0)
    wins=sum(improves(d) for *_,d in rows)
    losses=sum(d!=0 and not improves(d) for *_,d in rows)
    leading=max((abs(d) for *_,d in rows if improves(d) or prefer=="neither"),default=Decimal(0))
    ink,secondary,accent,rule=c["ink"],c["muted"],c["accent"],c["rule"]
    monofont="Consolas"
    before_ink=c["muted"]
    after_ink=accent

    def fmt(author_width, amt, scale):
        return max(1,int((Decimal(author_width)*abs(amt)/scale).quantize(Decimal("1"),rounding=ROUND_HALF_UP))) if amt else 0

    def frame(mode):
        delta=mode=="difference"
        title = words["change"] if delta else words["pair"]
        legend=words["above"].format(baseline=top["baselineLabel"],alternative=top["alternativeLabel"])
        desc = (f"{top['alternativeLabel']} − {top['baselineLabel']} · {top['unit']}"
                if delta else words["origin"]+"    /    "+legend)
        nodes=[
            _label(key("view_label"),title,inset,22,width-inset*2,42,30 if wide else 24,ink,700),
            _label(key("view_desc"),desc,inset,66,width-inset*2,36 if wide else 57,14,secondary),
        ]
        axis_y=panel_header-22
        axis_right=left+track-76
        if delta:
            nodes.append(_background(key("zero_axis"),center,panel_header-2,1,panel_height-panel_header-9,secondary))
            marks = [("left","−"+_format(delta_scale),left,"left"),("zero","0",center-38,"center"),
                     ("right","+"+_format(delta_scale),axis_right,"right")]
        else:
            marks = [("left","0",left,"left"),("right",_format(diag_scale),axis_right,"right")]
        for tid,label,x,anchor in marks:
            nodes.append(_label(key("axis_"+tid),label,x,axis_y,76,20,13,secondary,400,monofont,anchor))
        for i,(rid,label,base,alt,diff) in enumerate(rows):
            row = lambda suffix:key(rid+"_"+suffix)
            y=panel_header + row_height*i
            label_y=y+18 if wide else y+5
            strip=y+21 if wide else y+45
            nodes.append(_background(row("row_guide"),inset,y+row_height-2,width-inset*2,1,rule))
            nodes.append(_label(row("site"),label,inset,label_y,caption-14 if wide else width-2*inset,56 if wide else 38,
                                16 if wide else 14,ink,600))
            tail=left+track+9
            if delta:
                length=fmt(track//2, diff, delta_scale)
                better=improves(diff)
                focus=leading and abs(diff)==leading and (prefer=="neither" or better)
                tone=after_ink if better or prefer=="neither" else c["warning"]
                barwidth=max(1,length)
                nodes.append(_background(row("change"),center-length if diff<0 else center,strip+8,barwidth,18,tone if diff else rule,
                                         radius=min(4,barwidth//2)))
                sign=_format(diff,True)
                nodes.append(_label(row("delta_value"),sign,tail,strip-1,label_space-10,24,17 if wide else 12,ink,700,monofont))
                sense = ("same" if not diff else ("better" if better else "worse") if prefer!="neither" else ("up" if diff>0 else "down"))
                if focus and prefer!="neither":
                    sense="best"
                nodes.append(_label(row("direction"),words[sense],tail,strip+24,label_space-10,23,12,tone if focus else secondary,
                                    700 if focus else 400))
            else:
                for sid,value,yoff,tone in [("baseline",base,0,before_ink),("alternative",alt,20,after_ink)]:
                    length=fmt(track, value, diag_scale)
                    nodes.append(_background(row(sid+"_mark"),left,strip+yoff,max(1,length),10,tone,radius=min(3,length//2)))
                    nodes.append(_label(row(sid+"_value"),_format(value),tail,strip+yoff-6,label_space-10,24,15 if wide else 12,ink,600,monofont))
        return {"id":mode,"name":title,"root":_stack(key("figure"),width,panel_height,nodes,c["surface"])}

    # The metric, units, legend and goal are separate native text. A single
    # badge never replaces exact measurements or the signed change display.
    stats=words["tally"].format(wins=wins,losses=losses) if prefer!="neither" else words["n"].format(count=len(rows))
    goal=f"{top['metric']} · {top['unit']}" + (" · "+words["low" if prefer=="lower" else "high"] if prefer!="neither" else "")
    control_h=91 if wide else 149
    action_y=23 if wide else 93
    action_w=138 if wide else (width-2*inset-10)//2
    x_buttons=width-inset-2*action_w-10 if wide else inset
    ctx_w=max(80,x_buttons-inset*2 if wide else width-2*inset)
    controls=[
        _label(key("summary"),stats,inset,10,ctx_w,42,31 if wide else 19,ink,700),
        _label(key("goal"),goal,inset,49,ctx_w,40,14,secondary),
    ]
    for i,(mode,caption_text) in enumerate([("paired",words["pair_button"]),("difference",words["change_button"])]):
        control=key("show_"+mode)
        x=x_buttons+i*(action_w+10)
        controls.append({"id":control,"name":control,"type":"button","x":x,"y":action_y,"w":action_w,"h":44,"text":caption_text,
            "fontSize":15 if wide else 13,"fontWeight":600,"fill":c["surface"],"color":ink,
            "radius":8,"stroke":rule,"strokeWidth":1,"on":{"click":{"cases":[{"label":words["view"].format(caption_text),
                "actions":[{"type":"set-panel-state","target":key("view"),"state":mode}]}]}}})
    ordered=[first]+[n for n in ("paired","difference") if n!=first]
    states=[frame(n) for n in ordered]
    panel={"id":key("view"),"name":key("view"),"type":"dynamic-panel","w":width,"h":panel_height,"states":states}
    root={"id":key("evidence"),"name":key("evidence"),"type":"box","layout":"column","w":width,"h":"hug","gap":12,
          "children":[_stack(key("reading"),width,control_h,controls,c["emphasis"]),panel]}
    def validate_generated(node, keys):
        if node["id"] in keys:
            fail("E_COMPARISON",path,"Generated measurement id collides with authored data: "+node["id"])
        keys.add(node["id"])
        for child in node.get("children", []):
            validate_generated(child, keys)
        # A panel state has its own native diagram. The same data labels
        # have stable, locally scoped IDs in each state.
        for st in node.get("states", []):
            validate_generated(st["root"], keys.copy())
    validate_generated(root, issued)
    return root
