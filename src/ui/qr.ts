/** 把文字畫成 QR code。 */
import qrcode from 'qrcode-generator';

export function qrImage(text: string, label: string): SVGSVGElement {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  const make = (tag: string, props: Record<string, string>) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(props)) el.setAttribute(key, value);
    return el;
  };
  // 四周留白是 QR code 規格的一部分，沒有就可能掃不到
  const box = `-4 -4 ${size + 8} ${size + 8}`;
  const svg = make('svg', { class: 'qr', viewBox: box, role: 'img', 'aria-label': label });
  svg.append(
    make('rect', { x: '-4', y: '-4', width: `${size + 8}`, height: `${size + 8}`, fill: '#fff' }),
    make('path', { d: path, fill: '#000', 'shape-rendering': 'crispEdges' }),
  );
  return svg as SVGSVGElement;
}
