import { parseFragment, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { renderEquation } from '../editor/source/equation';
import { run, xml } from './docx-xml';

export const mathNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

const mathElement = (node: Tree.ChildNode): node is Tree.Element =>
  'tagName' in node && node.namespaceURI === 'http://www.w3.org/1998/Math/MathML';
const children = (node: Tree.Element) => node.childNodes.filter(mathElement);
const valueOf = (node: Tree.ChildNode): string => 'value' in node ? node.value : 'childNodes' in node ? node.childNodes.map(valueOf).join('') : '';
const mathScripts = new Set(['double-struck', 'fraktur', 'script', 'sans-serif', 'monospace']);
function mathRun(value: string, style = '', script = '') {
  const properties = (script ? `<m:scr m:val="${script}"/>` : '') + (style ? `<m:sty m:val="${style}"/>` : '');
  return `<m:r>${properties ? `<m:rPr>${properties}</m:rPr>` : ''}<m:t xml:space="preserve">${xml(value)}</m:t></m:r>`;
}

function officeMath(node: Tree.Element): string {
  const items = children(node), attr = (name: string) => node.attrs.find(a => a.name === name)?.value;
  const part = (i: number) => items[i] ? officeMath(items[i]) : '';
  const element = (tag: string, content: string) => `<m:${tag}>${content}</m:${tag}>`;
  const args = (...tags: string[]) => tags.map((tag, index) => element(tag, part(index))).join('');
  const bar = (position: 'top' | 'bot') => element('bar', `<m:barPr><m:pos m:val="${position}"/></m:barPr>` + args('e'));
  switch (node.tagName) {
    case 'annotation':
    case 'annotation-xml':
      return '';
    case 'mi':
    case 'mn':
    case 'mo':
    case 'mtext':
    case 'ms': {
      const variant = attr('mathvariant');
      const style = variant === 'bold-italic' ? 'bi' : variant === 'bold' ? 'b' : variant === 'italic' ? 'i' : variant === 'normal' || node.tagName !== 'mi' ? 'p' : '';
      const script = variant && mathScripts.has(variant) ? variant : '';
      return mathRun(valueOf(node), style, script);
    }
    case 'mspace':
      return mathRun(' ', 'p');
    case 'mfrac':
      return element('f', (Number.parseFloat(attr('linethickness') ?? '1') === 0 ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : '') + args('num', 'den'));
    case 'msqrt':
      return element('rad', '<m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>' + element('e', items.map(officeMath).join('')));
    case 'mroot':
      return element('rad', element('deg', part(1)) + element('e', part(0)));
    case 'msup':
      return element('sSup', args('e', 'sup'));
    case 'msub':
      return element('sSub', args('e', 'sub'));
    case 'msubsup':
      return element('sSubSup', args('e', 'sub', 'sup'));
    case 'munder':
      if (attr('accentunder') === 'true' && items[1] && valueOf(items[1]) === '‾') return bar('bot');
      return element('limLow', args('e', 'lim'));
    case 'mover':
      if (attr('accent') === 'true' && items[1] && valueOf(items[1]) === '‾') return bar('top');
      return attr('accent') === 'true' && items[1]
        ? element('acc', `<m:accPr><m:chr m:val="${xml(valueOf(items[1]))}"/></m:accPr>` + element('e', part(0)))
        : element('limUpp', args('e', 'lim'));
    case 'munderover':
      return element('limUpp', element('e', element('limLow', args('e', 'lim'))) + element('lim', part(2)));
    case 'mtable': {
      const columns = Math.max(1, ...items.map(row => children(row).length));
      const properties = `<m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="${columns}"/><m:mcJc m:val="center"/></m:mcPr></m:mc></m:mcs></m:mPr>`;
      return element('m', properties + items.map(row => {
        const cells = children(row);
        return element('mr', Array.from({length: columns}, (_, i) => element('e', cells[i] ? officeMath(cells[i]) : '')).join(''));
      }).join(''));
    }
    case 'mphantom':
      return element('phant', '<m:phantPr><m:show m:val="0"/></m:phantPr>' + element('e', items.map(officeMath).join('')));
    case 'menclose': {
      const notation = attr('notation')?.split(/\s+/) ?? [];
      const contents = element('e', items.map(officeMath).join(''));
      const strike = [
        ['horizontalstrike', 'strikeH'], ['verticalstrike', 'strikeV'],
        ['updiagonalstrike', 'strikeBLTR'], ['downdiagonalstrike', 'strikeTLBR'],
      ].filter(([name]) => notation.includes(name!)).map(([, tag]) => `<m:${tag} m:val="1"/>`).join('');
      if (notation.includes('box') || notation.includes('roundedbox')) return element('borderBox', contents);
      if (strike) {
        const hidden = ['hideTop', 'hideBot', 'hideLeft', 'hideRight'].map(tag => `<m:${tag} m:val="1"/>`).join('');
        return element('borderBox', element('borderBoxPr', hidden + strike) + contents);
      }
      return items.map(officeMath).join('');
    }
    default:
      return items.map(officeMath).join('');
  }
}

/** Convert KaTeX's semantic tree to Word math. Source and text are always XML-escaped. */
export function wordEquation(source: string, display = false): string {
  if (!source.trim()) return '';
  const markup = renderEquation(source, display, 'mathml');
  const root = markup && parseFragment(markup).childNodes[0];
  const math = root && 'childNodes' in root && root.childNodes.find(mathElement);
  if (!math) return run(source);
  const equation = `<m:oMath>${officeMath(math)}</m:oMath>`;
  return display ? `<m:oMathPara>${equation}</m:oMathPara>` : equation;
}
