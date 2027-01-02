import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertNotProtected, resolveWorkDir } from './engine.mjs';
import { spawnPythonSync } from './python.mjs';
import { nativeTableGrid } from './native-scene.mjs';
import { findChromeExecutable, launchChrome } from '../studio/cdp.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export function isHtmlInput(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.includes('\n')) return false;
  if (/^(?:https?|file):\/\//i.test(trimmed)) return true;
  return /\.html?(?:[?#].*)?$/i.test(trimmed);
}

function startLocalHtmlServer(rootDir) {
  const realRoot = realpathSync(rootDir);
  return createServer((req, res) => {
    try {
      const reqPath = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
      const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const full = realpathSync(resolve(realRoot, relPath));
      if (!full.startsWith(realRoot + sep) && full !== realRoot) {
        res.writeHead(404).end();
        return;
      }
      if (!statSync(full).isFile()) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader('Content-Type', MIME_TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream');
      createReadStream(full).on('error', () => res.destroy()).pipe(res);
    } catch {
      res.writeHead(404).end();
    }
  });
}

function rgbToHex(cssColor) {
  if (typeof cssColor !== 'string') return null;
  const trimmed = cssColor.trim();
  if (trimmed.startsWith('#')) {
    return trimmed.length === 4
      ? `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toUpperCase()
      : trimmed.slice(0, 7).toUpperCase();
  }
  const m = trimmed.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i);
  if (!m) return null;
  const alpha = m[4] === undefined ? 1 : Number(m[4]);
  if (alpha < 0.04) return null;
  const hex = [m[1], m[2], m[3]].map(v => Math.max(0, Math.min(255, Math.round(Number(v)))).toString(16).padStart(2, '0')).join('').toUpperCase();
  if (alpha < 0.99) {
    const aHex = Math.max(1, Math.min(255, Math.round(alpha * 255))).toString(16).padStart(2, '0').toUpperCase();
    return `#${hex}${aHex}`;
  }
  return `#${hex}`;
}

async function extractInBrowserDom(design = false, late = false, vectors = [], autoIndexes = []) {
    const svgNodes = autoIndexes.length ? document.querySelectorAll('svg') : [];
    const autoIcons = new Map(autoIndexes.map(i=>[svgNodes[i],i]));
    const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'HEAD', 'TITLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION', 'SOURCE', 'TRACK']);
    const INLINE_TEXT_ONLY = new Set(['SPAN', 'STRONG', 'EM', 'B', 'I', 'U', 'SMALL', 'CODE', 'MARK', 'ABBR', 'TIME', 'SUP', 'SUB']);
    const sx = window.scrollX || 0;
    const sy = window.scrollY || 0;

    const toHex = c => {
      if (!c) return null;
      const m = c.match(/^rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i);
      if (!m) return c.startsWith('#') ? c : null;
      const a = m[4] === undefined ? 1 : Number(m[4]);
      if (a < 0.04) return null;
      const h = [m[1], m[2], m[3]].map(n => Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, '0')).join('').toUpperCase();
      if (a < 0.99) return '#' + h + Math.max(1, Math.min(255, Math.round(a * 255))).toString(16).padStart(2, '0').toUpperCase();
      return '#' + h;
    };

    const imgToDataUrl = async el => {
      try {
        const w = Math.max(1, Math.round(el.getBoundingClientRect().width || el.naturalWidth || 100));
        const h = Math.max(1, Math.round(el.getBoundingClientRect().height || el.naturalHeight || 100));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.drawImage(el, 0, 0, w, h);
        return c.toDataURL('image/png');
      } catch {
        return null;
      }
    };

    const svgToDataUrl = async svgEl => {
      try {
        const r = svgEl.getBoundingClientRect();
        const w = Math.max(2, Math.round(r.width));
        const h = Math.max(2, Math.round(r.height));
        const clone = svgEl.cloneNode(true);
        if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        // An SVG loaded as an image has no access to the original page's
        // stylesheet, inherited currentColor or CSS variables. Freeze the
        // measured presentation on corresponding SVG elements first.
        const localIds = new Set([svgEl,...svgEl.querySelectorAll('[id]')].map(el=>el.id).filter(Boolean));
        const presentation = [
          'color','fill','fill-opacity','fill-rule','stroke','stroke-opacity','stroke-width',
          'stroke-linecap','stroke-linejoin','stroke-miterlimit','stroke-dasharray','stroke-dashoffset',
          'paint-order','vector-effect','opacity','display','visibility','overflow',
          'clip-rule','clip-path','mask','mask-type','filter','marker-start','marker-mid','marker-end',
          'stop-color','stop-opacity','flood-color','flood-opacity','lighting-color',
          'color-interpolation','color-interpolation-filters','shape-rendering','text-rendering',
          'font-family','font-size','font-style','font-weight','font-stretch','font-variant',
          'letter-spacing','word-spacing','text-anchor','dominant-baseline','alignment-baseline',
          'baseline-shift','text-decoration','direction','writing-mode','white-space',
          'transform','transform-origin','transform-box','x','y','cx','cy','r','rx','ry','d','width','height',
        ];
        const issues = new Set();
        const localReference = value => {
          try {
            const target = new URL(value, document.baseURI), here = new URL(document.URL);
            if (target.hash && target.origin===here.origin && target.pathname===here.pathname && target.search===here.search) {
              const id=decodeURIComponent(target.hash.slice(1));
              if(localIds.has(id)) return '#' + id;
              issues.add('references definitions outside the SVG');
            } else issues.add('external resources are not embedded in SVG fallback');
          } catch { issues.add('unresolved SVG reference'); }
          return null;
        };
        const safeCss = value => {
          let invalid=false;
          const rebased=value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi,(_m,a,b,c)=>{
            const local=localReference((a??b??c??'').trim());
            if(!local){invalid=true;return 'none';}
            return 'url('+JSON.stringify(local)+')';
          });
          return invalid ? null : rebased;
        };
        // Keep self-contained stylesheet declarations for <use> definitions.
        // CSSOM parsing drops @import without loading it; restrict copied
        // declarations to the presentation contract and same-SVG references.
        const embeddedCss = text => {
          const sheet = new CSSStyleSheet();
          if(/@import\b/i.test(text))issues.add('SVG stylesheet imports are not embedded');
          sheet.replaceSync(text);
          const declarations = style => [...style].flatMap(property=>{
            if(!presentation.includes(property)&&!property.startsWith('--'))return [];
            const value=style.getPropertyValue(property);
            // Custom properties are not normalized by CSSOM. Avoid escaped
            // tokens that could disguise a resource URL.
            if(property.startsWith('--')&&value.includes('\\')){
              issues.add('escaped SVG custom stylesheet value not embedded');return [];
            }
            const safe=safeCss(value);
            return safe===null?[]:[property+':'+safe+(style.getPropertyPriority(property)?' !important':'')+';'];
          }).join('');
          const render=rule=>{
            if(rule instanceof CSSStyleRule){
              return rule.selectorText+'{'+declarations(rule.style)+
                [...(rule.cssRules??[])].map(render).join('')+'}';
            }
            if(rule instanceof CSSMediaRule||rule instanceof CSSSupportsRule||
              (typeof CSSLayerBlockRule!=='undefined'&&rule instanceof CSSLayerBlockRule)){
              return rule.cssText.slice(0,rule.cssText.indexOf('{'))+'{'+[...rule.cssRules].map(render).join('')+'}';
            }
            issues.add('unsupported SVG stylesheet rule omitted');return '';
          };
          return [...sheet.cssRules].map(render).join('\n');
        };
        // The referenced shape in a <use> shadow tree can inherit color
        // from the instance, not the source element. Retain that local shape's
        // own authored attributes/inline style instead of baking an unrelated
        // computed black fill into the definition.
        const useDefinitions=new Set();
        for(const use of svgEl.querySelectorAll('use')){
          const ref=localReference(use.getAttribute('href')??use.getAttributeNS('http://www.w3.org/1999/xlink','href')??'');
          const target=ref&&[...svgEl.querySelectorAll('[id]')].find(el=>el.id===ref.slice(1));
          if(target){useDefinitions.add(target);for(const child of target.querySelectorAll('*'))useDefinitions.add(child);}
        }
        const originals=[svgEl,...svgEl.querySelectorAll('*')], copies=[clone,...clone.querySelectorAll('*')];
        for(const [i,el] of originals.entries()){
          const copy=copies[i], tag=el.localName.toLowerCase(), cs=getComputedStyle(el);
          if(tag==='style'){
            for(const attr of [...copy.attributes])if(!['media','type','id'].includes(attr.localName.toLowerCase()))copy.removeAttributeNode(attr);
            copy.textContent=embeddedCss(el.textContent);
            continue;
          }
          if(tag==='script'||tag==='animate'||tag==='animatetransform'||tag==='animatemotion'||tag==='set'){
            if(tag!=='script')issues.add('SVG animation captured only as a static approximation');
            copy.remove();continue;
          }
          if(tag==='foreignobject')issues.add('foreignObject HTML styling may differ in a raster SVG');
          if(tag==='use')issues.add('referenced definitions retain authored paint; page stylesheet dependencies may differ');
          for(const attr of [...copy.attributes]){
            const key=attr.localName.toLowerCase();
            if(key.startsWith('on') || key==='src'||key==='srcset'){copy.removeAttributeNode(attr);continue;}
            if(/url\(/i.test(attr.value) && key!=='style'){
              const safe=safeCss(attr.value);
              if(safe===null){copy.removeAttributeNode(attr);continue;}
              attr.value=safe;
            }
            if(key==='href'){
              if(tag==='image'&&/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(attr.value))continue;
              const local=localReference(attr.value);
              if(local)attr.value=local;else copy.removeAttributeNode(attr);
            }
          }
          if(useDefinitions.has(el)){
            for(const property of [...copy.style]){
              const safe=safeCss(copy.style.getPropertyValue(property));
              if(safe===null)copy.style.removeProperty(property);
              else copy.style.setProperty(property,safe,copy.style.getPropertyPriority(property));
            }
            continue;
          }
          copy.removeAttribute('style');
          if(i===0){
            copy.removeAttribute('opacity');
            copy.removeAttribute('transform');
            // Embedded stylesheet rules may target the root itself. Absolute
            // inline important values prevent them from baking the wrapper's
            // already accounted-for geometry and opacity into the image.
            copy.style.setProperty('opacity','1','important');
            copy.style.setProperty('transform','none','important');
            copy.style.setProperty('width',w+'px','important');
            copy.style.setProperty('height',h+'px','important');
          }
          for(const property of presentation){
            // The wrapper geometry and opacity are already represented by
            // RP/1; applying them inside the image again would double them.
            if(i===0&&['opacity','transform','transform-origin','transform-box','x','y','width','height'].includes(property)){
              if(property==='transform'&&cs.getPropertyValue(property)!=='none')
                issues.add('transformed SVG root may be clipped in its raster fallback');
              continue;
            }
            const value=cs.getPropertyValue(property);
            if(!value)continue;
            const safe=safeCss(value);
            if(safe!==null) copy.style.setProperty(property,safe,'important');
            else copy.style.setProperty(property,'none','important');
          }
        }
        for(const issue of issues) warn(svgEl,'SVG raster fallback: '+issue);
        clone.setAttribute('width', String(w));
        clone.setAttribute('height', String(h));
        const xml = new XMLSerializer().serializeToString(clone);
        const svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
        const img = new Image();
        await new Promise((resolveImg, rejectImg) => {
          img.onload = resolveImg;
          img.onerror = rejectImg;
          img.src = svgUrl;
        });
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        return c.toDataURL('image/png');
      } catch {
        return null;
      }
    };

    let count = 0;
    let truncated = false;
    const warnings = [];
    const seen = new Set();
    const warn = (el, feature) => {
      if (warnings.length < 100) warnings.push({ node: el.id || el.localName, feature });
    };
    if (design) {
      for (const el of document.querySelectorAll('[id]')) {
        if (seen.has(el.id)) throw Error('Duplicate HTML id: '+el.id);
        seen.add(el.id);
      }
      if (document.querySelectorAll('*').length > 1600) throw Error('HTML exceeds the 1600-element design limit');
      if ([...document.images].some(img => !/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(img.currentSrc || img.src)))
        throw Error('Design images must be embedded PNG/JPEG/WebP/GIF data');
      if (document.querySelector('iframe,object,embed,video,audio,canvas,meta[http-equiv="refresh" i]'))
        throw Error('Live embedded content and automatic navigation are not allowed in editable design');
      if ([...document.images].some(img=>!img.complete || !img.naturalWidth))
        throw Error('An embedded design image could not be decoded');
    }
    const MAX_NODES = 420;
    const labelTextForControl = el => {
      if (el.labels && el.labels.length > 0) return (el.labels[0].textContent || '').trim();
      const parentLabel = el.closest('label');
      if (parentLabel) return (parentLabel.textContent || '').trim();
      const sib = el.nextElementSibling;
      if (sib && (sib.tagName === 'LABEL' || sib.tagName === 'SPAN')) return (sib.textContent || '').trim();
      return '';
    };

    // Collect rendered text independently of the element-to-widget traversal.
    // Use DOM identity so duplicate words in different rows cannot hide a loss.
    const textRuns = [], runIndex = new Map();
    function* textNodes(el) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) yield n;
    }
    if (late) for (const n of textNodes(document.body)) {
      const el = n.parentElement;
      if (!n.data.trim() || el.closest('svg,select,textarea,script,style,noscript,template')) continue;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && getComputedStyle(el).display !== 'contents') continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const rects = [...range.getClientRects()].filter(r => r.width && r.height)
        .map(r => ({ x: r.x + sx, y: r.y + sy, w: r.width, h: r.height }));
      if (!rects.length) continue;
      runIndex.set(n, textRuns.length);
      textRuns.push({ anchor: el.closest('[id]')?.id || 'root', text: n.data, rects });
    }
    const runsFor = el => late ? { runIds: [...textNodes(el)].filter(n => runIndex.has(n)).map(n => runIndex.get(n)) } : {};

    const onlyInlineChildren = (el, depth = 0) => {
      if (depth > 16) return false;
      if (el.children.length === 0) return true;
      if(late && Array.from(el.children).some(ch=>ch.id) &&
         !Array.from(el.childNodes).some(ch=>ch.nodeType===Node.TEXT_NODE&&ch.textContent.trim()))
        return false; // Keep explicitly named HTML leaves individually addressable.
      return Array.from(el.children).every(ch => {
        const tag=(ch.tagName||'').toUpperCase();
        if (design && tag==='BR')return true;
        if(design && ['absolute','fixed','sticky'].includes(getComputedStyle(ch).position))return false;
        return INLINE_TEXT_ONLY.has(tag) && (ch.children.length === 0 ||
          (late && getComputedStyle(ch).display === 'inline' && onlyInlineChildren(ch, depth + 1)));
      });
    };

    const parseRadius = cs => {
      const vals = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius]
        .map(v => parseFloat(v) || 0);
      const maxR = Math.max(...vals);
      return maxR > 0 ? Math.round(maxR) : undefined;
    };

    const extractBorders = cs => {
      const sides = [
        ['top', parseFloat(cs.borderTopWidth) || 0, toHex(cs.borderTopColor)],
        ['right', parseFloat(cs.borderRightWidth) || 0, toHex(cs.borderRightColor)],
        ['bottom', parseFloat(cs.borderBottomWidth) || 0, toHex(cs.borderBottomColor)],
        ['left', parseFloat(cs.borderLeftWidth) || 0, toHex(cs.borderLeftColor)],
      ].filter(([, w, col]) => w > 0 && col);
      if (!sides.length) return {};
      if (sides.length === 4 && sides.every(s => Math.abs(s[1] - sides[0][1]) < 0.6 && s[2] === sides[0][2])) {
        return { stroke: sides[0][2], strokeWidth: Math.max(1, Math.round(sides[0][1])) };
      }
      // RP/1's compiler consumes per-side booleans (or a numeric mask);
      // emitting a human-readable "bottom left" string here made the imported
      // .rp1 fail later in layout with int("bottom"). Normalize at the source.
      return {
        stroke: sides[0][2],
        strokeWidth: Math.max(1, Math.round(sides[0][1])),
        borderTop: sides.some(s => s[0] === 'top'),
        borderRight: sides.some(s => s[0] === 'right'),
        borderBottom: sides.some(s => s[0] === 'bottom'),
        borderLeft: sides.some(s => s[0] === 'left'),
      };
    };

    const walk = async (el, depth) => {
      if (!el) return null;
      if (depth > 16 || count >= MAX_NODES) { truncated = true; return null; }
      const tag = (el.tagName || '').toUpperCase();
      if (SKIP.has(tag)) return null;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return null;
      const actualRect=el.getBoundingClientRect();
      // A perfectly valid absolute-positioned composition can leave body at
      // zero CSS height. Its root canvas is the viewport, not body content.
      const rect=design&&el===document.body
        ? {left:Math.min(0,actualRect.left),top:Math.min(0,actualRect.top),
          width:Math.max(window.innerWidth,actualRect.width),height:Math.max(window.innerHeight,actualRect.height)}
        : actualRect;
      if (rect.width < 2 || rect.height < 2) return null;
      if (design) {
        const isMedia = tag === 'IMG';
        if (cs.transform !== 'none' || cs.rotate !== 'none' || cs.scale !== 'none' || cs.translate !== 'none') warn(el, 'CSS transform projected as bounding box');
        if (cs.backgroundImage !== 'none' && !cs.backgroundImage.includes('gradient')) warn(el, 'CSS background image omitted; use an explicit <img>');
        if (cs.clipPath !== 'none' || cs.maskImage !== 'none' || cs.filter !== 'none' || cs.backdropFilter !== 'none' || cs.mixBlendMode !== 'normal') warn(el, 'CSS clip/mask/filter/blend not guaranteed in Axure');
        if (['::before','::after'].some(p=>!['normal','none'].includes(getComputedStyle(el,p).content))) warn(el, 'CSS pseudo-element ignored; use a named real element');
        if (['scroll','auto','hidden'].some(o=>o===cs.overflowX||o===cs.overflowY) && (el.scrollWidth>rect.width+2||el.scrollHeight>rect.height+2)) warn(el, 'nested CSS scrolling/clipping may differ');
        if ((isMedia || tag === 'SVG' && !el.hasAttribute('data-rp-native') && !vectors.includes(el.id)) && (rect.width > 3840 || rect.height > 2160)) throw Error('A media asset exceeds the drawable budget: '+el.id);
        if (isMedia && cs.objectFit !== 'fill') warn(el, 'image object-fit projected as its measured image box');
      }

      count++;
      const absX = Math.round(rect.left + sx);
      const absY = Math.round(rect.top + sy);
      const w = Math.max(2, Math.round(rect.width));
      const h = Math.max(2, Math.round(rect.height));

      // A URL blocked during measurement must not survive as paint in the
      // generated offline preview.
      const supportedDesignGradient=design && cs.backgroundImage.includes('gradient')
        && !/\b(?:url|image(?:-set)?|cross-fade|element)\s*\(/i.test(cs.backgroundImage);
      const bgImg = (!design && cs.backgroundImage.includes('gradient') || supportedDesignGradient)
        ? cs.backgroundImage : null;
      if(design && cs.backgroundImage!=='none'&&!supportedDesignGradient&&cs.backgroundImage.includes('gradient'))
        warn(el,'CSS gradient with external or unsupported paint omitted');
      const fill = bgImg || toHex(cs.backgroundColor);
      const radius = parseRadius(cs);
      const borders = extractBorders(cs);
      const shadow = cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow : undefined;
      const opacity = parseFloat(cs.opacity) < 0.99 ? Number(parseFloat(cs.opacity).toFixed(2)) : undefined;
      const color = toHex(cs.color);
      const fontSize = Math.max(10, Math.round(parseFloat(cs.fontSize) || 14));
      const rawWeight = parseInt(cs.fontWeight, 10);
      const fontWeight = Number.isFinite(rawWeight) ? rawWeight : 400;
      const rawLh = parseFloat(cs.lineHeight);
      const lineHeight = Number.isFinite(rawLh) && rawLh > 0 ? Math.round(rawLh) : undefined;
      const textAlign = tag === 'TH' && cs.textAlign === '-webkit-center' ? 'center'
        : ['center', 'right', 'left'].includes(cs.textAlign) ? cs.textAlign
        : design && ['start', 'end'].includes(cs.textAlign)
          ? ((cs.textAlign === 'start') === (cs.direction === 'rtl') ? 'right' : 'left') : undefined;
      const letterSpacing = design && parseFloat(cs.letterSpacing);
      const requestedFamily = (cs.fontFamily || '').split(',')[0]?.replace(/["']/g, '').trim() || undefined;
      const fontFamily=design&&requestedFamily&&!/^[\p{L}\p{N}_. -]{1,100}$/u.test(requestedFamily) ? undefined : requestedFamily;
      if(design&&requestedFamily&&!fontFamily)warn(el,'unsafe or unsupported font family ignored');

      const tablePart = ({TABLE:'table', THEAD:'rowgroup', TBODY:'rowgroup', TFOOT:'rowgroup',
        TR:'row', TD:'cell', TH:'cell'})[tag] ?? el.getAttribute('role');
      const cell = ['cell','columnheader','rowheader','gridcell'].includes(tablePart);
      const base = {
        domId: el.id || null,
        ...(['table','row','rowgroup'].includes(tablePart) ? {tablePart} : {}),
        ...(cell ? {tablePart: [el.colSpan, el.rowSpan].every(v=>v === undefined || v === 1)
          && !el.hasAttribute('aria-colspan') && !el.hasAttribute('aria-rowspan') ? 'cell' : 'span'} : {}),
        ...(design ? { name: el.getAttribute('data-rp-name') || undefined, keep: !!el.id,
          accessibleLabel: (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim() || undefined,
          order: cs.position==='static' ? 0 : (Number(cs.zIndex) || 0) * 2 + 1 } : {}),
        tag,
        absX,
        absY,
        w,
        h,
        ...(fill ? { fill } : {}),
        ...(radius !== undefined ? { radius } : {}),
        ...borders,
        ...(shadow ? { shadow } : {}),
        ...(opacity !== undefined ? { opacity } : {}),
      };

      if (design && el.hasAttribute('data-rp-slot')) return {...base, kind:'box', children:[]};
      if (tag === 'HR') {
        return { ...base, kind: 'divider', color: borders.stroke || fill || '#CBD5E1' };
      }
      if (tag === 'IMG') {
        const dataUrl = await imgToDataUrl(el);
        return { ...base, kind: 'image', dataUrl, alt: el.alt || '' };
      }
      if (tag === 'SVG') {
        if (design && (el.hasAttribute('data-rp-native') || vectors.includes(el.id))) return {...base, kind:'box',children:[]};
        if (autoIcons.has(el)) return {...base,kind:'image',vectorIndex:autoIcons.get(el)};
        if (design) warn(el, 'unmarked SVG imported as one image, not editable curves');
        const dataUrl = await svgToDataUrl(el);
        if (!dataUrl && design) throw Error('SVG raster fallback could not be rendered: '+(el.id||'svg'));
        return { ...base, kind: 'image', dataUrl, isSvg: true };
      }
      if (tag === 'INPUT') {
        const itype = (el.type || 'text').toLowerCase();
        if (itype === 'hidden') return null;
        if (itype === 'checkbox' || itype === 'radio') {
          // A frozen design owns the browser's control rectangle. Enlarging it
          // around nearby copy can cover the next real input and break clicks.
          // Associated HTML label paint remains a separate measured text node.
          const text = design ? '' : (labelTextForControl(el) || (itype === 'checkbox' ? '复选框' : '单选项'));
          if(design&&el.labels?.length) warn(el,'HTML label remains separate editable text; declare label-click behavior explicitly if required');
          const labelEl = (el.labels && el.labels[0]) || el.closest('label')
            || (el.nextElementSibling && (el.nextElementSibling.tagName === 'LABEL' || el.nextElementSibling.tagName === 'SPAN') ? el.nextElementSibling : null);
          const labelBox = labelEl ? labelEl.getBoundingClientRect() : null;
          const estTextW = Array.from(text).reduce((sum, ch) => sum + (ch.charCodeAt(0) > 127 ? fontSize * 1.15 : fontSize * 0.65), 0);
          const ctrlW = Math.max(base.w, labelBox ? Math.ceil(labelBox.width) + 16 : 0, Math.ceil(estTextW + 32), 48);
          const ctrlH = Math.max(base.h, labelBox ? Math.ceil(labelBox.height) : 0, 24);
          return {
            ...base,
            w: design ? base.w : ctrlW,
            h: design ? base.h : ctrlH,
            kind: itype,
            checked: Boolean(el.checked),
            text,
            ...(itype === 'radio' && el.name ? { group: design && el.form
              ? 'form_' + Array.from(document.forms).indexOf(el.form) + '_' + el.name : el.name } : {}),
            ...(el.disabled ? { disabled: true } : {}),
            ...(color ? { color } : {}),
            fontSize,
          };
        }
        if (itype === 'button' || itype === 'submit' || itype === 'reset') {
          return {
            ...base,
            kind: 'button',
            text: el.value || '按钮',
            ...(color ? { color } : {}),
            fontSize,
            fontWeight,
            ...(el.disabled ? { disabled: true } : {}),
          };
        }
        if(design && itype!=='text') warn(el,'Native text field cannot preserve HTML input type '+itype);
        return {
          ...base,
          kind: 'input',
          value: el.value || '',
          placeholder: el.placeholder || '',
          ...(el.readOnly ? {readOnly:true} : {}),
          ...(el.maxLength > 0 ? { maxLength: el.maxLength } : {}),
          ...(el.disabled ? { disabled: true } : {}),
          ...(color ? { color } : {}),
          fontSize,
        };
      }
      if (tag === 'TEXTAREA') {
        return {
          ...base,
          kind: 'input',
          multiline: true,
          value: el.value || '',
          placeholder: el.placeholder || '',
          ...(el.readOnly ? {readOnly:true} : {}),
          ...(el.maxLength > 0 ? { maxLength: el.maxLength } : {}),
          ...(el.disabled ? { disabled: true } : {}),
          ...(color ? { color } : {}),
          fontSize,
        };
      }
      if (tag === 'SELECT') {
        const optionNodes=Array.from(el.options), kept=optionNodes.filter(o=>(o.textContent||'').trim());
        const options=kept.map(o=>o.textContent.trim());
        const listbox=Boolean(design && (el.multiple || el.size>1));
        if(design && (kept.length!==optionNodes.length || kept.some(o=>o.disabled || o.closest('optgroup') || o.value!==o.textContent.trim()))) {
          warn(el,'Native select cannot preserve blank/disabled/grouped options or option values different from visible labels');
        }
        const selectedIndices=kept.flatMap((o,i)=>o.selected?[i]:[]);
        return {
          ...base,
          kind: listbox ? 'listbox' : 'combobox',
          options: options.length ? options : ['选项1'],
          ...(listbox ? { multiple:Boolean(el.multiple), selectedIndices } : {selectedIndex:selectedIndices[0]??0}),
          ...(el.disabled ? { disabled: true } : {}),
          ...(color ? { color } : {}),
          fontSize,
        };
      }
      const link = tag === 'A' || el.getAttribute('role') === 'link';
      const container = late && (link && el.childElementCount > 0 ||
        (tag === 'BUTTON' || el.getAttribute('role') === 'button') && el.querySelector('svg,img'));
      if (!container && (tag === 'BUTTON' || el.getAttribute('role') === 'button' ||
          ((tag === 'A' || late && link) && onlyInlineChildren(el)))) {
        const label = (el.innerText ?? el.textContent ?? '').trim();
        const txt = late ? label : label.slice(0, 120);
        if (txt || el.children.length === 0) {
          return {
            ...base,
            kind: 'button',
            ...runsFor(el),
            text: txt || '按钮',
            ...(color ? { color } : {}),
            fontSize,
            fontWeight,
            ...(fontFamily ? { fontFamily } : {}),
            ...(el.disabled ? { disabled: true } : {}),
          };
        }
      }

      if (!container && onlyInlineChildren(el)) {
        const rawText=(el.innerText ?? el.textContent ?? '').trim();
        const fullText=design
          ? rawText.split('\n').map(line=>line.trim().replace(/[\t ]+/g,' ')).join('\n')
          : rawText.replace(/\s+/g,' ');
        if (design && fullText.length>4000) throw Error('Editable copy longer than 4000 chars: '+(el.id||tag));
        const txt=design ? fullText : fullText.slice(0,400);
        if (txt && (design || !el.closest('label[for]'))) {
          const range = document.createRange();
          range.selectNodeContents(el);
          const ink = range.getBoundingClientRect();
          const padL = parseFloat(cs.paddingLeft) || 0;
          const padR = parseFloat(cs.paddingRight) || 0;
          const fragments = late ? [...textNodes(el)].filter(n => runIndex.has(n) || !n.data.trim()) : [...el.childNodes];
          const rawSpans = fragments.map(child => {
            const style = late ? getComputedStyle(child.parentElement) : child.nodeType === Node.ELEMENT_NODE ? getComputedStyle(child) : cs;
            return { text: child.textContent.replace(/\s+/g, ' '), fontSize: Math.round(parseFloat(style.fontSize) || fontSize),
              fontWeight: Number(style.fontWeight) || fontWeight, color: toHex(style.color) || color || '#000000' };
          }).filter(span => span.text);
          const spans = [];
          let pendingSpace = '';
          for (const span of rawSpans) {
            if (!span.text.trim()) {
              if (spans.length) pendingSpace = ' ';
              continue;
            }
            const nextText = pendingSpace ? pendingSpace + span.text.trimStart() : span.text;
            pendingSpace = '';
            spans.push({ ...span, text: nextText });
          }
          const largestFont = Math.max(fontSize, ...spans.map(span => span.fontSize));
          const isPara = ink.height > largestFont * 1.65;
          const distinct = new Set(spans.map(({ fontSize, fontWeight, color }) => [fontSize, fontWeight, color].join('/')));
          const extraW = !cell && !isPara ? Math.max(w, Math.ceil(ink.width + padL + padR + 2)) : w;
          const parentRect = el.parentElement?.getBoundingClientRect?.();
          const flushRight = Boolean(parentRect && parentRect.width > 0 && Math.abs(parentRect.right - rect.right) <= 2 && rect.left - parentRect.left > 24);
          const adjAbsX = extraW > w && flushRight ? Math.max(Math.round(parentRect.left + sx), absX - (extraW - w)) : absX;
          return {
            ...base,
            ...runsFor(el),
            ...(letterSpacing ? { letterSpacing } : {}),
            absX: adjAbsX,
            w: extraW,
            textPaddingX: cell || fill || borders.stroke ? Math.round((padL + padR) / 2) : 0,
            ...(distinct.size > 1 && !fullText.includes('\n') ? { spans } : {}),
            kind: isPara ? 'paragraph' : 'label',
            text: txt,
            ...(color ? { color } : {}),
            fontSize,
            fontWeight,
            ...(lineHeight ? { lineHeight } : {}),
            ...(textAlign ? { textAlign } : (!design && flushRight && !isPara ? { textAlign: 'right' } : {})),
            ...(fontFamily ? { fontFamily } : {}),
          };
        }
      }

      const children = [];
      for (const ch of late ? el.childNodes : el.children) {
        if (ch.nodeType !== Node.ELEMENT_NODE) {
          if (!runIndex.has(ch)) continue;
          if (count >= MAX_NODES) { truncated = true; break; }
          const runId = runIndex.get(ch), { text, rects } = textRuns[runId];
          const x = Math.min(...rects.map(r => r.x)), y = Math.min(...rects.map(r => r.y));
          const right = Math.max(...rects.map(r => r.x + r.w)), bottom = Math.max(...rects.map(r => r.y + r.h));
          count++;
          children.push({ kind: rects.length === 1 ? 'label' : 'paragraph', order: 0, runIds: [runId],
            absX: Math.round(x), absY: Math.round(y), w: Math.ceil(right - x), h: Math.ceil(bottom - y),
            text: text.trim().replace(/\s+/g, ' '), textPaddingX: 0, fontSize, fontWeight, fontFamily,
            color, lineHeight, ...(letterSpacing ? { letterSpacing } : {}) });
          continue;
        }
        const parsed = await walk(ch, depth + 1);
        if (parsed) children.push(parsed);
      }
      if (design) children.sort((a,b)=>a.order-b.order);
      if (cell && !children.length) return {...base,kind:'label',text:'',fontSize,fontWeight,color,fontFamily,textAlign};
      if (!children.length && !fill && !borders.stroke && !shadow && !(late&&el.id)) return null;
      return { ...base, kind: 'box', children };
    };

    const bodyCs = getComputedStyle(document.body);
    const content = [...document.body.children].filter(el => !SKIP.has(el.tagName)).map(el => el.getBoundingClientRect())
      .filter(r => r.width > 0 && r.height > 0);
    const contentBounds = content.length ? {
      x: Math.min(...content.map(r => r.left)) + sx,
      y: Math.min(...content.map(r => r.top)) + sy,
      right: Math.max(...content.map(r => r.right)) + sx,
      bottom: Math.max(...content.map(r => r.bottom)) + sy,
    } : null;
    const behaviors = [];
    for (const el of document.querySelectorAll('[onclick], [onchange], [oninput], [onsubmit], a[href]')) {
      for (const trigger of ['onclick', 'onchange', 'oninput', 'onsubmit']) {
        if (el.hasAttribute(trigger)) behaviors.push({ nodeId: el.id || null, trigger, code: el.getAttribute(trigger).slice(0, 2048) });
      }
      if (el.matches('a[href]')) behaviors.push({ nodeId: el.id || null, trigger: 'href', code: el.getAttribute('href') });
    }
    const listener = /getElementById\(\s*['"]([^'"]+)['"]\s*\)\s*\.\s*addEventListener\(\s*['"]([a-z]+)['"]/gi;
    for (const script of document.scripts) {
      for (const binding of script.textContent.matchAll(listener)) {
        behaviors.push({ nodeId: binding[1], trigger: binding[2], code: binding[0], scriptListener: true });
      }
    }
    const rootTree = await walk(document.body, 0);
    return {
      title: document.title || (design ? null : 'HTML 导入页'),
      url: location.href,
      bodyFill: toHex(bodyCs.backgroundColor) || toHex(getComputedStyle(document.documentElement).backgroundColor) || '#FFFFFF',
      pageW: Math.max(320, Math.round(document.documentElement.scrollWidth || window.innerWidth)),
      pageH: Math.max(320, Math.round(document.documentElement.scrollHeight || window.innerHeight)),
      root: rootTree,
      ...(late ? { textRuns } : {}),
      contentBounds,
      behaviors, warnings, truncated,
    };
}

function normalizeImportedTree(node, parentAbsX, parentAbsY, state) {
  if (!node) return null;
  // Collapsing pure wrapper containers with 1 child prevents deep empty nesting in RP/1 & Studio.
  let cur = node;
  while (
    cur.kind === 'box'
    && !cur.fill
    && !cur.stroke
    && !cur.borderSides
    && !cur.borderTop && !cur.borderRight && !cur.borderBottom && !cur.borderLeft
    && !cur.shadow
    && cur.radius === undefined
    && cur.opacity === undefined
    && Array.isArray(cur.children)
    && cur.children.length === 1
    && !cur.keep
    && (!cur.tablePart || cur.tablePart === 'rowgroup')
    && cur !== state.rootRef
  ) {
    cur = cur.children[0];
  }

  let baseId = String(cur.domId || `html_${cur.kind.replace(/[^a-z0-9_]/gi, '_')}_${++state.seq}`)
    .replace(/[^A-Za-z0-9_-]/g, '_');
  if (!/^[A-Za-z_]/.test(baseId)) baseId = `n_${baseId}`;
  let id = baseId;
  let dup = 2;
  while (state.usedIds.has(id)) id = `${baseId}_${dup++}`;
  state.usedIds.add(id);

  const relX = Math.round(cur.absX - parentAbsX);
  const relY = Math.round(cur.absY - parentAbsY);
  const out = {
    id,
    type: cur.kind === 'box' ? 'box' : cur.kind,
    x: cur === state.rootRef ? 0 : state.editableDesign ? relX : Math.max(0, relX),
    y: cur === state.rootRef ? 0 : state.editableDesign ? relY : Math.max(0, relY),
    w: Math.max(4, Math.round(cur.w)),
    h: Math.max(4, Math.round(cur.h)),
  };

  if (cur.name) out.name=cur.name;
  if (cur.accessibleLabel && state.accessibleLabels) state.accessibleLabels.set(id, cur.accessibleLabel);
  if (cur.tablePart) state.tableParts.set(id, cur.tablePart);
  if (state.editableDesign && state.usedExactIds.has(id) && cur.domId!==id)
    throw Object.assign(Error('HTML id conflicts with a generated RP/1 id: '+id), { code:'E_DESIGN_ID' });
  if (cur.domId && !state.nodesByDomId.has(cur.domId)) state.nodesByDomId.set(cur.domId, out);
  if (out.type === 'box') out.layout = 'stack';
  if (cur.fill) {
    out.fill = cur.fill;
    state.bgHistogram.set(cur.fill, (state.bgHistogram.get(cur.fill) || 0) + 1);
  }
  if (cur.radius !== undefined) out.radius = cur.radius;
  if (cur.stroke) out.stroke = cur.stroke;
  if (cur.strokeWidth) out.strokeWidth = cur.strokeWidth;
  if (cur.borderSides) out.borderSides = cur.borderSides;
  if (cur.borderTop) out.borderTop = true;
  if (cur.borderRight) out.borderRight = true;
  if (cur.borderBottom) out.borderBottom = true;
  if (cur.borderLeft) out.borderLeft = true;
  if (cur.shadow) out.shadow = cur.shadow;
  if (cur.opacity !== undefined) out.opacity = cur.opacity;

  if (cur.vectorIndex!==undefined) {
    // Allocate the same ID as the frozen image, even for an anonymous SVG.
    state.vectorIds.set(cur.vectorIndex,id);
    out.type='box';
  } else if (cur.kind === 'image') {
    if (cur.dataUrl && state.assetsDir) {
      const m = cur.dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
      if (m) {
        const buf = Buffer.from(m[2], 'base64');
        const hash = createHash('sha1').update(buf).digest('hex').slice(0, 12);
        const prefix = cur.isSvg ? 'html-svg' : 'html-img';
        const fileName = `${prefix}-${hash}.${m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase()}`;
        const assetAbs = join(state.assetsDir, fileName);
        mkdirSync(state.assetsDir, { recursive: true });
        if (!existsSync(assetAbs)) writeFileSync(assetAbs, buf);
        out.src = `assets/${fileName}`;
        state.savedAssets.push(out.src);
        if (cur.isSvg) state.svgCount++;
        else state.imageCount++;
      }
    }
    if (!out.src) {
      out.type = 'box';
      out.fill = out.fill || '#E2E8F0';
    }
  } else if (cur.kind === 'divider') {
    out.color = cur.color || '#CBD5E1';
  } else if (cur.kind === 'checkbox' || cur.kind === 'radio') {
    state.formControlCount++;
    out.text = cur.text || '';
    out.checked = Boolean(cur.checked);
    if (cur.group) out.group = cur.group;
    if (cur.disabled) out.disabled = true;
    if (cur.color) out.color = cur.color;
    if (cur.fontSize) out.fontSize = cur.fontSize;
  } else if (cur.kind === 'combobox' || cur.kind === 'listbox') {
    state.formControlCount++;
    out.options = cur.options;
    if(cur.kind==='listbox') {
      out.multiple=Boolean(cur.multiple);
      out.selectedIndices=cur.selectedIndices??[];
    } else out.selectedIndex = cur.selectedIndex ?? 0;
    if (cur.disabled) out.disabled = true;
    if (cur.color) out.color = cur.color;
    if (cur.fontSize) out.fontSize = cur.fontSize;
  } else if (cur.kind === 'input') {
    state.formControlCount++;
    if (cur.multiline) out.multiline = true;
    if (cur.readOnly) out.readOnly = true;
    if (cur.value) out.value = cur.value;
    if (cur.placeholder) out.placeholder = cur.placeholder;
    if (cur.maxLength) out.maxLength = cur.maxLength;
    if (cur.disabled) out.disabled = true;
    if (cur.color) out.color = cur.color;
    if (cur.fontSize) out.fontSize = cur.fontSize;
  } else if (cur.kind === 'button') {
    state.formControlCount++;
    out.text = cur.text || '按钮';
    if (cur.color) out.color = cur.color;
    if (cur.fontSize) out.fontSize = cur.fontSize;
    if (cur.fontWeight) out.fontWeight = cur.fontWeight;
    if (cur.fontFamily) out.fontFamily = cur.fontFamily;
    if (cur.disabled) out.disabled = true;
  } else if (cur.kind === 'label' || cur.kind === 'paragraph') {
    out.text = cur.text || '';
    if (cur.color) {
      out.color = cur.color;
      state.textHistogram.set(cur.color, (state.textHistogram.get(cur.color) || 0) + 1);
    }
    if (cur.fontSize) out.fontSize = cur.fontSize;
    if (cur.fontWeight) out.fontWeight = cur.fontWeight;
    if (cur.spans) out.spans = cur.spans;
    if (cur.textPaddingX !== undefined) out.textPaddingX = cur.textPaddingX;
    if (cur.lineHeight) out.lineHeight = cur.lineHeight;
    if (cur.textAlign) out.align = cur.textAlign;
    if (cur.letterSpacing) out.letterSpacing = cur.letterSpacing;
    if (cur.fontFamily) out.fontFamily = cur.fontFamily;
  }

  if (Array.isArray(cur.children) && cur.children.length > 0 && out.type === 'box') {
    out.children = cur.children
      .map(ch => normalizeImportedTree(ch, cur.absX, cur.absY, state))
      .filter(Boolean);
  }
  if (cur.runIds?.length) {
    const runs = cur.runIds.map(index => state.textRuns[index]);
    const ink = text => text.replace(/\s+/g, '').toLowerCase();
    if (ink(runs.map(run => run.text).join('')) !== ink(out.text))
      throw Object.assign(Error('Rendered copy changed at '+id), {code:'E_DESIGN_TEXT_LOSS'});
    for (const run of runs) run.nodeId = cur === state.rootRef ? 'root' : id;
  }
  state.nodeCount++;
  return out;
}

function importHtmlBehaviors(behaviors, state, originalUrl) {
  const id = String.raw`document\.getElementById\(\s*(['"])([\w:-]+)\1\s*\)`;
  const getTarget = raw => state.nodesByDomId.get(raw);
  const textAssignment = new RegExp(`^${id}\\s*\\.\\s*(?:textContent|innerText)\\s*=\\s*(.+)$`);
  const visibleAssignment = new RegExp(`^${id}\\s*\\.\\s*(style\\.display|hidden)\\s*=\\s*(.+)$`);
  const atom = /(?:document\.getElementById\(\s*(['"])([\w:-]+)\1\s*\)\.value)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/y;
  const marks = { onclick: 'click', onchange: 'change', oninput: 'change', href: 'click' };
  const literal = value => {
    const token = value.replace(/;\s*$/, '').trim();
    if (token.startsWith('"')) {
      try { return JSON.parse(token); } catch { return null; }
    }
    if (/^'[^'\\]*'$/.test(token)) return token.slice(1, -1);
    return null;
  };
  const linkAction = href => {
    if (typeof href !== 'string') return null;
    if (href.startsWith('#')) {
      const target = getTarget(href.slice(1));
      return target ? { type: 'scroll-to', target: target.id } : null;
    }
    try {
      const url = new URL(href, originalUrl);
      return ['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol)
        ? { type: 'open-link', url: url.href, window: 'current' } : null;
    } catch { return null; }
  };
  const items = [];
  for (const signal of behaviors) {
    const node = getTarget(signal.nodeId);
    const code = signal.code.trim().replace(/;\s*$/, '');
    let action;
    if (node && marks[signal.trigger] && !signal.scriptListener) {
      const text = code.match(textAssignment);
      const display = code.match(visibleAssignment);
      const nav = code.match(/^(?:window\.)?location\.href\s*=\s*(.+)$/);
      if (signal.trigger === 'href') action = linkAction(code);
      else if (nav) action = linkAction(literal(nav[1]));
      else if (text && getTarget(text[2])) {
        const expression = text[3];
        const args = [];
        let offset = 0;
        while (offset < expression.length) {
          while (/\s/.test(expression[offset] || '')) offset++;
          atom.lastIndex = offset;
          const found = atom.exec(expression);
          if (!found) break;
          const referenced = found[2] ? getTarget(found[2]) : null;
          const value = found[3] ? literal(found[3]) : referenced && ['input', 'combobox'].includes(referenced.type) ? { widget: referenced.id } : null;
          if (value === null) break;
          args.push(value);
          offset = atom.lastIndex;
          while (/\s/.test(expression[offset] || '')) offset++;
          if (offset < expression.length && expression[offset++] !== '+') { offset = -1; break; }
          if (expression[offset - 1] === '+' && offset >= expression.length) { offset = -1; break; }
        }
        if (args.length && offset === expression.length) action = { type: 'set-text', target: getTarget(text[2]).id,
          text: args.length === 1 ? args[0] : { fn: 'concat', args } };
      } else if (display && getTarget(display[2])) {
        const selector = display[3] === 'hidden' ? display[4] : literal(display[4]);
        const hidden = display[3] === 'hidden' ? selector === 'true' : selector === 'none';
        if ((display[3] === 'hidden' ? ['true', 'false'] : ['none', 'block', '']).includes(selector)) {
          action = { type: hidden ? 'hide' : 'show', target: getTarget(display[2]).id };
        }
      }
    }
    if (action) {
      const event = marks[signal.trigger];
      node.on ??= {};
      (node.on[event] ??= []).push(action);
      items.push({ nodeId: node.id, trigger: signal.trigger, status: 'converted', rp1Action: action });
    } else {
      items.push({ nodeId: signal.nodeId, trigger: signal.trigger, status: 'dropped', source: code.slice(0, 160),
        reason: !node ? '没有对应的可编辑源节点。' : '超出受支持的静态 DOM 动作范围。' });
    }
  }
  const converted = items.filter(item => item.status === 'converted').length;
  return { detected: items.length, converted, dropped: items.length - converted, items };
}

export async function importHtmlToRp1Spec(input, {
  viewport = null,
  cwd = null,
  assetsDir = null,
  name = null,
  domain = null,
  timeoutMs = 15000,
  fitCanvas = 'auto',
} = {}) {
  findChromeExecutable();
  const rawInput = String(input).trim();
  let server = null;
  let targetUrl = rawInput;
  let localHtmlPath = null;

  if (/^file:\/\//i.test(rawInput)) {
    localHtmlPath = fileURLToPath(rawInput);
  } else if (!/^https?:\/\//i.test(rawInput)) {
    const workDir = resolveWorkDir(cwd);
    localHtmlPath = isAbsolute(rawInput) ? resolve(rawInput) : resolve(workDir, rawInput);
  }

  if (localHtmlPath) {
    assertNotProtected(localHtmlPath);
    if (!existsSync(localHtmlPath)) {
      throw Object.assign(new Error(`HTML 文件不存在：${localHtmlPath}`), { code: 'E_HTML_INPUT_NOT_FOUND' });
    }
    server = startLocalHtmlServer(dirname(localHtmlPath));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    targetUrl = `http://127.0.0.1:${server.address().port}/${encodeURIComponent(basename(localHtmlPath))}`;
  }

  let effectiveDomain = domain === 'mobile' || domain === 'web'
    ? domain
    : ((viewport?.width && viewport.width <= 520) ? 'mobile' : 'web');
  const vp = {
    width: Math.min(3840, Math.max(320, Math.round(viewport?.width ?? (effectiveDomain === 'mobile' ? 402 : 1280)))),
    height: Math.min(2160, Math.max(320, Math.round(viewport?.height ?? (effectiveDomain === 'mobile' ? 874 : 900)))),
    dpr: viewport?.dpr ?? 1,
  };

  let browser = null;
  try {
    browser = await launchChrome({ headless: true, width: vp.width, height: vp.height, dpr: vp.dpr });
    const page = await browser.openPage('about:blank');
    await page.send('Emulation.setScriptExecutionDisabled', { value: true });
    await page.navigate(targetUrl, timeoutMs);
    await page.send('Emulation.setScriptExecutionDisabled', { value: false });
    await page.evaluate('document.fonts ? document.fonts.ready.catch(() => {}) : Promise.resolve()');
    await new Promise(r => setTimeout(r, 120));
    const extracted = await page.evaluate(`(${extractInBrowserDom.toString()})()`, { timeoutMs });
    if (!extracted || !extracted.root) {
      throw Object.assign(new Error(`无法从页面提取可见结构：${targetUrl}`), { code: 'E_HTML_EXTRACT_EMPTY' });
    }

    return normalizeHtmlSnapshot(extracted, { vp, domain, assetsDir, fitCanvas, name, effectiveDomain, localHtmlPath, targetUrl });
  } finally {
    try { await browser?.close(); } catch {}
    try { server?.close(); server?.closeAllConnections?.(); } catch {}
  }
}


export { extractInBrowserDom };

// Only semantic HTML tables qualify. Delay conversion until after action and
// repeater binding so a row with behavior never disappears into a static grid.
export function promoteHtmlTables(root, parts, events = []) {
  const tables = [];
  if (!parts.size) return tables;
  const referenced = new Set();
  function collectRefs(value) {
    if (typeof value === 'string') referenced.add(value.split('/').at(-1));
    else if (value && typeof value === 'object') {
      for (const [key,child] of Object.entries(value)) if (key !== 'type') collectRefs(child);
    }
  }
  collectRefs(events);
  const plain = n => !n.on && !referenced.has(n.id) && !n.radius && !n.shadow && n.opacity === undefined
    && (!n.fill || /^#[a-f0-9]{6}$/i.test(n.fill));
  const sides = ['borderLeft','borderTop','borderRight','borderBottom'];
  const mask = n => sides.reduce((bits,key,i) => n[key] ? bits | (1 << i) : bits, 0) || n.borderSides || 15;
  // A TableCell has a single stroke style. Transfer row separators and
  // outside edges only when that style can represent all visible sides.
  function transferEdges(cell, owner, edges) {
    if (!owner?.stroke || !(mask(owner) & edges)) return true;
    if (cell.stroke && (cell.stroke !== owner.stroke || cell.strokeWidth !== owner.strokeWidth)) return false;
    cell.borderSides = (cell.stroke ? mask(cell) : 0) | (mask(owner) & edges);
    for (const key of sides) delete cell[key];
    cell.stroke = owner.stroke;
    cell.strokeWidth = owner.strokeWidth;
    return true;
  }
  function project(table) {
    if (table.type !== 'box' || !plain(table)) return;
    const rows = [];
    for (const section of table.children ?? []) {
      if (parts.get(section.id) === 'row') rows.push([section, null]);
      else if (parts.get(section.id) === 'rowgroup' && plain(section) && !section.name) {
        for (const row of section.children ?? []) rows.push([row, section]);
      } else return;
    }
    const columns = rows[0]?.[0].children?.length;
    if (!columns) return;
    const cells = [];
    for (const [r,[row, section]] of rows.entries()) {
      if (parts.get(row.id) !== 'row' || !plain(row) || row.name || row.children?.length !== columns) return;
      for (const [c,cell] of row.children.entries()) {
        if (parts.get(cell.id) !== 'cell' || !['label','paragraph'].includes(cell.type) || !plain(cell)) return;
        const fill = cell.fill ?? row.fill ?? section?.fill ?? table.fill;
        const flat = {...cell, ...(fill ? {fill} : {}), x:cell.x + row.x + (section?.x ?? 0), y:cell.y + row.y + (section?.y ?? 0)};
        const outside = (c === 0 ? 1 : 0) | (c === columns - 1 ? 4 : 0);
        if (!transferEdges(flat,row,outside | 2 | 8)
          || !transferEdges(flat,section,outside | (row === section?.children[0] ? 2 : 0) | (row === section?.children.at(-1) ? 8 : 0))
          || !transferEdges(flat,table,outside | (r === 0 ? 2 : 0) | (r === rows.length - 1 ? 8 : 0))) return;
        cells.push(flat);
      }
    }
    // Browsers give plain HTML tables 2px border-spacing by default. Only
    // absorb these gaps where neither borders nor backgrounds would grow.
    const unpainted = cells.every(c => !c.stroke && !c.fill);
    const grid = nativeTableGrid(cells, columns, table.w, table.h, unpainted ? 2 : 1);
    if (!grid) return;
    for (const [i,cell] of cells.entries()) {
      const r = Math.floor(i / columns), c = i % columns;
      Object.assign(cell, {x:grid.xs[c], y:grid.ys[r], w:grid.widths[c], h:grid.heights[r]});
    }
    for (const key of ['fill','stroke','strokeWidth','borderSides',...sides]) delete table[key];
    table.children = cells;
    table.tableColumns = columns;
    tables.push({id:table.id, type:'table', name:table.name ?? table.id, rowCount:rows.length, columnCount:columns});
  }
  function visit(node) {
    if (parts.get(node.id) === 'table') project(node);
    for (const child of node.children ?? []) visit(child);
  }
  visit(root);
  return tables;
}

export function normalizeHtmlSnapshot(extracted, {
  vp, domain, assetsDir, fitCanvas, name, effectiveDomain, localHtmlPath, targetUrl, editableDesign=false,
}) {
    const state = {
      textRuns: extracted.textRuns,
      rootRef: extracted.root, editableDesign, usedExactIds:new Set(),
      seq: 0,
      usedIds: new Set(['root']),
      assetsDir,
      savedAssets: [],
      nodeCount: 0,
      formControlCount: 0,
      imageCount: 0,
      svgCount: 0,
      nodesByDomId: new Map(),
      tableParts: new Map(),vectorIds:new Map(),accessibleLabels:new Map(),
      bgHistogram: new Map(),
      textHistogram: new Map(),
    };
    if (editableDesign) {
      if (extracted.truncated) throw Object.assign(Error('Design exceeds the 420 drawable node / 16 level limit'),{code:'E_DESIGN_NODE_LIMIT'});
      const seen=new Set(['root']);
      const collect=n=>{
        if (n.domId && n!==extracted.root) {
          if (!/^[A-Za-z_][A-Za-z0-9_-]{0,55}$/.test(n.domId)||seen.has(n.domId))
            throw Object.assign(Error('Editable HTML requires unique RP/1 ids: '+n.domId), {code:'E_DESIGN_ID'});
          seen.add(n.domId);state.usedExactIds.add(n.domId);
        }
        for(const child of n.children||[])collect(child);
      };
      collect(extracted.root);
      if (extracted.pageW > 3840 || extracted.pageH > 4800) throw Object.assign(Error('Design canvas exceeds 3840 × 4800'),{code:'E_DESIGN_CANVAS'});
      // HTML may scroll vertically; record the authored viewport and warn about horizontal expansion.
      if (extracted.pageW>vp.width) extracted.warnings.push({node:'root',feature:'horizontal overflow: full-width content is preserved but exceeds the requested viewport'});
    }
    const bounds = extracted.contentBounds;
    const narrow = bounds && bounds.right - bounds.x <= vp.width * 0.75;
    const cropContent = bounds && (fitCanvas === 'content' || (fitCanvas === 'auto' && narrow));
    if (cropContent) {
      Object.assign(extracted.root, { absX: Math.round(bounds.x), absY: Math.round(bounds.y),
        w: Math.max(32, Math.round(bounds.right - bounds.x)), h: Math.max(32, Math.round(bounds.bottom - bounds.y)) });
      if (!domain && extracted.root.w <= 520) effectiveDomain = 'mobile';
    }
    const rootNode = normalizeImportedTree(extracted.root, 0, 0, state);
    rootNode.id = 'root';
    const lost = state.textRuns?.find(run => !run.nodeId);
    if (lost) throw Object.assign(Error('Unmapped visible copy at '+lost.anchor+': '+lost.text.slice(0, 60)), {code:'E_DESIGN_TEXT_LOSS'});
    if (!cropContent) {
      rootNode.w = Math.max(rootNode.w, Math.min(3840, extracted.pageW || vp.width));
      rootNode.h = fitCanvas === 'auto' && bounds
        ? Math.max(320, Math.min(4800, Math.ceil(bounds.bottom)))
        : Math.max(rootNode.h, Math.min(4800, extracted.pageH || vp.height));
    }
    const behaviorReport = editableDesign
      ? { detected: extracted.behaviors.length, converted: 0, dropped: extracted.behaviors.length,
        handling: 'HTML code/links are never run or translated; declare native actions.' }
      : importHtmlBehaviors(extracted.behaviors, state, localHtmlPath ? pathToFileURL(localHtmlPath).href : extracted.url);
    rootNode.fill = rootNode.fill || extracted.bodyFill || '#FFFFFF';

    const topSolidColor = map => [...map.entries()].find(([c]) => /^#[0-9A-Fa-f]{6}$/.test(c))?.[0];
    const palette = {
      bg: rgbToHex(extracted.bodyFill) || '#F8FAFC',
      surface: '#FFFFFF',
      'surface-2': '#F1F5F9',
      border: '#CBD5E1',
      text: topSolidColor(state.textHistogram) || '#0F172A',
      muted: '#64748B',
      brand: topSolidColor(state.bgHistogram) || '#2563EB',
    };

    const pageW = rootNode.w;
    const pageH = rootNode.h;
    const spec = {
      language: 'rp/1',
      target: 9,
      name: name || extracted.title || 'HTML 导入原型',
      domain: effectiveDomain,
      theme: effectiveDomain === 'mobile' ? 'mobile-hifi' : 'enterprise-light',
      palette,
      pages: [
        {
          id: 'page_1',
          name: (extracted.title || 'Page 1').slice(0, 60),
          canvas: { w: pageW, h: pageH },
          root: rootNode,
        },
      ],
    };

    const summary = {
      behaviorReport, fitCanvas,
      url: localHtmlPath ? basename(localHtmlPath) : targetUrl,
      title: extracted.title || null, pageW, pageH, nodeCount: state.nodeCount,
      formControlCount: state.formControlCount, imageCount: state.imageCount, svgCount: state.svgCount,
      ...(editableDesign ? { warnings: extracted.warnings } : {}),
    };
    if (editableDesign) return { spec, assets: state.savedAssets, summary, textRuns: state.textRuns, tableParts: state.tableParts, vectorIds:state.vectorIds, accessibleLabels:state.accessibleLabels };
    promoteHtmlTables(rootNode, state.tableParts, [...state.nodesByDomId.values()].map(n=>n.on).filter(Boolean));
    const dslProc = spawnPythonSync(['-B', '-c', `
import json, sys
sys.path.insert(0, sys.argv[1])
from rp_dsl import spec_to_dsl
sys.stdout.write(spec_to_dsl(json.loads(sys.stdin.read())))
`, SCRIPTS_DIR], {
      input: JSON.stringify(spec),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    if (dslProc.status !== 0) {
      throw Object.assign(new Error(`HTML 转 RP/1 源码失败：${dslProc.stderr || dslProc.stdout || dslProc.error?.message}`), { code: 'E_HTML_TO_RP1' });
    }

    return {
      spec,
      rp1Text: `# HTML 行为接管：发现 ${behaviorReport.detected}，转换 ${behaviorReport.converted}，未转换 ${behaviorReport.dropped}。\n${dslProc.stdout}`,
      assets: state.savedAssets,
      summary,
    };
}
