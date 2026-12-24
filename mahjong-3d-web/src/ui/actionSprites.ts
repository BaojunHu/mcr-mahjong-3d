import cancelSrc from '../assets/actions/cancel.png';
import chiSrc from '../assets/actions/chi.png';
import inkSrc from '../assets/actions/ink.png';
import kongSrc from '../assets/actions/kong.png';
import passSrc from '../assets/actions/pass.png';
import pungSrc from '../assets/actions/pung.png';
import tingSrc from '../assets/actions/ting.png';
import winSrc from '../assets/actions/win.png';
import { ActionSprite } from '../net/enums';

export const ACTION_SPRITE_SRC: Record<ActionSprite, string> = {
  [ActionSprite.Chi]: chiSrc,
  [ActionSprite.Pung]: pungSrc,
  [ActionSprite.Kong]: kongSrc,
  [ActionSprite.Win]: winSrc,
  [ActionSprite.Pass]: passSrc,
  [ActionSprite.Cancel]: cancelSrc,
  [ActionSprite.Ting]: tingSrc,
  [ActionSprite.Ink]: inkSrc,
};

export const ACTION_SPRITE_ALT: Record<ActionSprite, string> = {
  [ActionSprite.Chi]: '吃',
  [ActionSprite.Pung]: '碰',
  [ActionSprite.Kong]: '杠',
  [ActionSprite.Win]: '胡',
  [ActionSprite.Pass]: '过',
  [ActionSprite.Cancel]: '取消',
  [ActionSprite.Ting]: '听',
  [ActionSprite.Ink]: '墨迹背景',
};
