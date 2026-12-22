import './debugTiles.css';
import { createTileAtlas } from './scene/textures';
import { faceLabel } from './rules/faces';

interface FaceGroup {
  title: string;
  note?: string;
  keys: string[];
}

const groups: FaceGroup[] = [
  {
    title: '万子',
    keys: Array.from({ length: 9 }, (_, i) => `${i + 1}m`),
  },
  {
    title: '筒子',
    note: '一筒花心；二筒上蓝下绿；六筒上 2 绿 + 下 4 红；七筒上 3 斜排绿 + 下 4 红',
    keys: Array.from({ length: 9 }, (_, i) => `${i + 1}p`),
  },
  {
    title: '条子',
    note: '幺鸡；三条上 1 下 2；七条上 1 红 + 中列蓝；八条上下连竹；九条中列红',
    keys: Array.from({ length: 9 }, (_, i) => `${i + 1}s`),
  },
  {
    title: '字牌',
    keys: ['E', 'S', 'W', 'N', 'C', 'F', 'P'],
  },
  {
    title: '花牌',
    keys: ['spring', 'summer', 'autumn', 'winter', 'plum', 'orchid', 'chrysanthemum', 'bamboo'],
  },
  {
    title: '牌背',
    keys: ['back'],
  },
];

function render(): void {
  const root = document.getElementById('debug-app');
  if (!root) return;
  const atlas = createTileAtlas();
  const thumbs = atlas.thumbnails;

  const page = document.createElement('div');
  page.className = 'debug-shell';

  const header = document.createElement('header');
  header.className = 'debug-header';
  const titleWrap = document.createElement('div');
  const title = document.createElement('h1');
  title.textContent = '牌面检查';
  const sub = document.createElement('p');
  sub.textContent = '与 3D 场景共用同一张 Canvas 图集。点击任意牌面可放大查看；发现渲染错误的牌请直接截图反馈。';
  titleWrap.append(title, sub);
  const back = document.createElement('a');
  back.href = './index.html';
  back.className = 'debug-back';
  back.textContent = '返回游戏';
  header.append(titleWrap, back);
  page.append(header);

  const lightbox = document.createElement('div');
  lightbox.className = 'debug-lightbox hidden';
  const lightboxInner = document.createElement('div');
  lightboxInner.className = 'debug-lightbox-inner';
  const bigImg = document.createElement('img');
  const bigLabel = document.createElement('div');
  bigLabel.className = 'debug-lightbox-label';
  lightboxInner.append(bigImg, bigLabel);
  lightbox.append(lightboxInner);
  lightbox.addEventListener('click', () => lightbox.classList.add('hidden'));

  for (const group of groups) {
    const section = document.createElement('section');
    section.className = 'debug-group';
    const heading = document.createElement('div');
    heading.className = 'debug-group-head';
    const h2 = document.createElement('h2');
    h2.textContent = group.title;
    heading.append(h2);
    if (group.note) {
      const note = document.createElement('span');
      note.textContent = group.note;
      heading.append(note);
    }
    section.append(heading);

    const grid = document.createElement('div');
    grid.className = `debug-grid${group.keys.length === 1 ? ' single' : ''}`;
    for (const key of group.keys) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'debug-card';
      const img = document.createElement('img');
      img.src = thumbs.get(key) ?? '';
      img.alt = faceLabel(key);
      img.draggable = false;
      const label = document.createElement('div');
      label.className = 'debug-card-label';
      const name = document.createElement('strong');
      name.textContent = faceLabel(key);
      const code = document.createElement('span');
      code.textContent = key;
      label.append(name, code);
      card.append(img, label);
      card.addEventListener('click', () => {
        bigImg.src = img.src;
        bigImg.alt = img.alt;
        bigLabel.textContent = `${faceLabel(key)} (${key})`;
        lightbox.classList.remove('hidden');
      });
      grid.append(card);
    }
    section.append(grid);
    page.append(section);
  }

  page.append(lightbox);
  root.append(page);
  atlas.texture.dispose();
}

render();
