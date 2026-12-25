/**
 * 语音清单（由 scripts/audio-audit/build-manifest.mjs 生成，请勿手改）
 * 数据源：audio-audit/voice-groups.json（人工确认后的最终映射）
 * 音频：/audio/voice/*.mp3，文件位于 mahjong-3d-web/public/audio/voice
 */
import { SystemSound, VoiceAction, VoiceKind, VoiceLine } from '../net/enums';
import { STRUCTURE_KEYS } from '../rules/faces';

/** 牌面键，与 STRUCTURE_KEYS 一致（1m~9m / 1p~9p / 1s~9s / E S W N C F P） */
export type VoiceFace = (typeof STRUCTURE_KEYS)[number];

export interface VoiceClip {
  /** 文件名去掉扩展名 */
  readonly id: string;
  /** 原始文件名 */
  readonly file: string;
  /** 声音类型（男女叫牌 / 男女台词 / 系统 / 音效 / 其他 / 未分类） */
  readonly kind: VoiceKind;
  /** 时长（毫秒） */
  readonly durationMs: number;
  /** 牌面喊话 */
  readonly face?: VoiceFace;
  /** 动作喊话 */
  readonly action?: VoiceAction;
  /** 台词子类 */
  readonly line?: VoiceLine;
  /** 系统音语义 */
  readonly sound?: SystemSound;
  /** 人工备注 */
  readonly note?: string;
}

/** 语音文件目录（vite public 下） */
export const VOICE_AUDIO_BASE = '/audio/voice/';

export interface VoiceFilter {
  readonly kind?: VoiceKind;
  readonly face?: VoiceFace;
  readonly action?: VoiceAction;
  readonly line?: VoiceLine;
  readonly sound?: SystemSound;
}

export const VOICE_CLIPS: readonly VoiceClip[] = [
  { id: 'p1_24_1wan', file: 'p1_24_1wan.mp3', kind: VoiceKind.MaleCall, durationMs: 400, face: '1m' },
  { id: 'p2_22_1wan', file: 'p2_22_1wan.mp3', kind: VoiceKind.FemaleCall, durationMs: 384, face: '1m' },
  { id: 'p1_32_2wan', file: 'p1_32_2wan.mp3', kind: VoiceKind.FemaleCall, durationMs: 384, face: '2m' },
  { id: 'p2_24_2wan', file: 'p2_24_2wan.mp3', kind: VoiceKind.MaleCall, durationMs: 448, face: '2m' },
  { id: 'p2_04_3wan', file: 'p2_04_3wan.mp3', kind: VoiceKind.MaleCall, durationMs: 528, face: '3m' },
  { id: 'p2_14_3wan', file: 'p2_14_3wan.mp3', kind: VoiceKind.FemaleCall, durationMs: 624, face: '3m' },
  { id: 'p1_41_4wan', file: 'p1_41_4wan.mp3', kind: VoiceKind.FemaleCall, durationMs: 496, face: '4m' },
  { id: 'p2_20_4wan', file: 'p2_20_4wan.mp3', kind: VoiceKind.MaleCall, durationMs: 320, face: '4m' },
  { id: 'p1_58_5wan', file: 'p1_58_5wan.mp3', kind: VoiceKind.FemaleCall, durationMs: 464, face: '5m' },
  { id: 'p2_38_5wan', file: 'p2_38_5wan.mp3', kind: VoiceKind.MaleCall, durationMs: 552, face: '5m' },
  { id: 'p2_02_6wan', file: 'p2_02_6wan.mp3', kind: VoiceKind.FemaleCall, durationMs: 544, face: '6m' },
  { id: 'p2_35_6wan', file: 'p2_35_6wan.mp3', kind: VoiceKind.MaleCall, durationMs: 424, face: '6m' },
  { id: 'p1_46_7wan', file: 'p1_46_7wan.mp3', kind: VoiceKind.FemaleCall, durationMs: 528, face: '7m' },
  { id: 'p2_15_7wan', file: 'p2_15_7wan.mp3', kind: VoiceKind.MaleCall, durationMs: 560, face: '7m' },
  { id: 'p1_38_8wan', file: 'p1_38_8wan.mp3', kind: VoiceKind.FemaleCall, durationMs: 496, face: '8m' },
  { id: 'p1_54_8wan', file: 'p1_54_8wan.mp3', kind: VoiceKind.MaleCall, durationMs: 616, face: '8m' },
  { id: 'p2_11_9wan', file: 'p2_11_9wan.mp3', kind: VoiceKind.FemaleCall, durationMs: 520, face: '9m' },
  { id: 'p2_13_9wan', file: 'p2_13_9wan.mp3', kind: VoiceKind.MaleCall, durationMs: 584, face: '9m' },
  { id: 'p1_18_1胡同', file: 'p1_18_1胡同.mp3', kind: VoiceKind.MaleCall, durationMs: 448, face: '1p' },
  { id: 'p2_23_1胡同', file: 'p2_23_1胡同.mp3', kind: VoiceKind.FemaleCall, durationMs: 464, face: '1p' },
  { id: 'p1_60_2胡同', file: 'p1_60_2胡同.mp3', kind: VoiceKind.FemaleCall, durationMs: 544, face: '2p' },
  { id: 'p2_27_2胡同', file: 'p2_27_2胡同.mp3', kind: VoiceKind.MaleCall, durationMs: 624, face: '2p' },
  { id: 'p2_16_3胡同', file: 'p2_16_3胡同.mp3', kind: VoiceKind.FemaleCall, durationMs: 608, face: '3p' },
  { id: 'p2_34_3胡同', file: 'p2_34_3胡同.mp3', kind: VoiceKind.MaleCall, durationMs: 560, face: '3p' },
  { id: 'p2_10_4胡同', file: 'p2_10_4胡同.mp3', kind: VoiceKind.FemaleCall, durationMs: 632, face: '4p' },
  { id: 'p2_42_4胡同', file: 'p2_42_4胡同.mp3', kind: VoiceKind.MaleCall, durationMs: 936, face: '4p' },
  { id: 'p2_06_5胡同', file: 'p2_06_5胡同.mp3', kind: VoiceKind.FemaleCall, durationMs: 528, face: '5p' },
  { id: 'p2_12_5胡同', file: 'p2_12_5胡同.mp3', kind: VoiceKind.MaleCall, durationMs: 552, face: '5p' },
  { id: 'p2_29_6胡同', file: 'p2_29_6胡同.mp3', kind: VoiceKind.FemaleCall, durationMs: 624, face: '6p' },
  { id: 'p2_40_6胡同', file: 'p2_40_6胡同.mp3', kind: VoiceKind.MaleCall, durationMs: 624, face: '6p' },
  { id: 'p2_26_7胡同', file: 'p2_26_7胡同.mp3', kind: VoiceKind.FemaleCall, durationMs: 536, face: '7p' },
  { id: 'p2_36_7胡同', file: 'p2_36_7胡同.mp3', kind: VoiceKind.MaleCall, durationMs: 384, face: '7p' },
  { id: 'p1_52_8胡同', file: 'p1_52_8胡同.mp3', kind: VoiceKind.FemaleCall, durationMs: 504, face: '8p' },
  { id: 'p2_17_8胡同', file: 'p2_17_8胡同.mp3', kind: VoiceKind.MaleCall, durationMs: 696, face: '8p' },
  { id: 'p2_09_9胡同', file: 'p2_09_9胡同.mp3', kind: VoiceKind.FemaleCall, durationMs: 712, face: '9p' },
  { id: 'p2_21_9胡同', file: 'p2_21_9胡同.mp3', kind: VoiceKind.MaleCall, durationMs: 512, face: '9p' },
  { id: 'p1_19_1条', file: 'p1_19_1条.mp3', kind: VoiceKind.MaleCall, durationMs: 648, face: '1s' },
  { id: 'p1_42_1条', file: 'p1_42_1条.mp3', kind: VoiceKind.FemaleCall, durationMs: 696, face: '1s' },
  { id: 'p1_48_2条', file: 'p1_48_2条.mp3', kind: VoiceKind.MaleCall, durationMs: 552, face: '2s' },
  { id: 'p2_28_2条', file: 'p2_28_2条.mp3', kind: VoiceKind.FemaleCall, durationMs: 552, face: '2s' },
  { id: 'p2_05_3条', file: 'p2_05_3条.mp3', kind: VoiceKind.MaleCall, durationMs: 456, face: '3s' },
  { id: 'p2_07_3条', file: 'p2_07_3条.mp3', kind: VoiceKind.FemaleCall, durationMs: 544, face: '3s' },
  { id: 'p2_25_4条', file: 'p2_25_4条.mp3', kind: VoiceKind.FemaleCall, durationMs: 496, face: '4s' },
  { id: 'p2_30_4条', file: 'p2_30_4条.mp3', kind: VoiceKind.MaleCall, durationMs: 600, face: '4s' },
  { id: 'p2_03_5条', file: 'p2_03_5条.mp3', kind: VoiceKind.FemaleCall, durationMs: 512, face: '5s' },
  { id: 'p2_32_5条', file: 'p2_32_5条.mp3', kind: VoiceKind.MaleCall, durationMs: 568, face: '5s' },
  { id: 'p2_01_6条', file: 'p2_01_6条.mp3', kind: VoiceKind.FemaleCall, durationMs: 656, face: '6s' },
  { id: 'p2_08_6条', file: 'p2_08_6条.mp3', kind: VoiceKind.MaleCall, durationMs: 464, face: '6s' },
  { id: 'p1_59_7条', file: 'p1_59_7条.mp3', kind: VoiceKind.FemaleCall, durationMs: 488, face: '7s' },
  { id: 'p2_46_7条', file: 'p2_46_7条.mp3', kind: VoiceKind.MaleCall, durationMs: 424, face: '7s' },
  { id: 'p1_30_8条', file: 'p1_30_8条.mp3', kind: VoiceKind.MaleCall, durationMs: 584, face: '8s' },
  { id: 'p2_19_8条', file: 'p2_19_8条.mp3', kind: VoiceKind.FemaleCall, durationMs: 552, face: '8s' },
  { id: 'p2_18_9条', file: 'p2_18_9条.mp3', kind: VoiceKind.FemaleCall, durationMs: 624, face: '9s' },
  { id: 'p2_39_9条', file: 'p2_39_9条.mp3', kind: VoiceKind.MaleCall, durationMs: 856, face: '9s' },
  { id: 'p1_29_g 东风', file: 'p1_29_g 东风.mp3', kind: VoiceKind.FemaleCall, durationMs: 544, face: 'E' },
  { id: 'p1_39_东风', file: 'p1_39_东风.mp3', kind: VoiceKind.MaleCall, durationMs: 600, face: 'E' },
  { id: 'p1_33_南丰', file: 'p1_33_南丰.mp3', kind: VoiceKind.MaleCall, durationMs: 856, face: 'S' },
  { id: 'p1_50_g 南丰', file: 'p1_50_g 南丰.mp3', kind: VoiceKind.FemaleCall, durationMs: 712, face: 'S' },
  { id: 'p1_44_g 西峰', file: 'p1_44_g 西峰.mp3', kind: VoiceKind.FemaleCall, durationMs: 656, face: 'W' },
  { id: 'p1_49_西峰', file: 'p1_49_西峰.mp3', kind: VoiceKind.MaleCall, durationMs: 712, face: 'W' },
  { id: 'p1_43_g 北峰', file: 'p1_43_g 北峰.mp3', kind: VoiceKind.FemaleCall, durationMs: 608, face: 'N' },
  { id: 'p1_53_北峰', file: 'p1_53_北峰.mp3', kind: VoiceKind.MaleCall, durationMs: 808, face: 'N' },
  { id: 'p1_16_g 中路', file: 'p1_16_g 中路.mp3', kind: VoiceKind.FemaleCall, durationMs: 648, face: 'C' },
  { id: 'p1_17_钟', file: 'p1_17_钟.mp3', kind: VoiceKind.MaleCall, durationMs: 904, face: 'C' },
  { id: 'p1_25_fa', file: 'p1_25_fa.mp3', kind: VoiceKind.FemaleCall, durationMs: 656, face: 'F' },
  { id: 'p1_35_fa', file: 'p1_35_fa.mp3', kind: VoiceKind.MaleCall, durationMs: 792, face: 'F' },
  { id: 'p1_37_g 白', file: 'p1_37_g 白.mp3', kind: VoiceKind.FemaleCall, durationMs: 728, face: 'P' },
  { id: 'p1_57_bai', file: 'p1_57_bai.mp3', kind: VoiceKind.MaleCall, durationMs: 808, face: 'P' },
  { id: 'p1_20_g 志', file: 'p1_20_g 志.mp3', kind: VoiceKind.FemaleCall, durationMs: 352, action: VoiceAction.Chow, note: '吃' },
  { id: 'p1_23_chi', file: 'p1_23_chi.mp3', kind: VoiceKind.MaleCall, durationMs: 394, action: VoiceAction.Chow },
  { id: 'p1_08_彭', file: 'p1_08_彭.mp3', kind: VoiceKind.MaleCall, durationMs: 344, action: VoiceAction.Pung },
  { id: 'p1_11_g 彭', file: 'p1_11_g 彭.mp3', kind: VoiceKind.FemaleCall, durationMs: 376, action: VoiceAction.Pung },
  { id: 'p1_06_g 岗', file: 'p1_06_g 岗.mp3', kind: VoiceKind.FemaleCall, durationMs: 488, action: VoiceAction.Kong },
  { id: 'p1_09_岗', file: 'p1_09_岗.mp3', kind: VoiceKind.MaleCall, durationMs: 440, action: VoiceAction.Kong },
  { id: 'p1_02_g 胡', file: 'p1_02_g 胡.mp3', kind: VoiceKind.FemaleCall, durationMs: 2480, action: VoiceAction.Win, note: '胡' },
  { id: 'p1_36_1', file: 'p1_36_1.mp3', kind: VoiceKind.FemaleCall, durationMs: 2312, action: VoiceAction.Ting, note: '听' },
  { id: 'p1_45_2', file: 'p1_45_2.mp3', kind: VoiceKind.MaleCall, durationMs: 2448, action: VoiceAction.Ting, note: '听' },
  { id: 'p2_37_g 不', file: 'p2_37_g 不.mp3', kind: VoiceKind.FemaleCall, durationMs: 650, action: VoiceAction.ReplaceFlower },
  { id: 'p2_41_不', file: 'p2_41_不.mp3', kind: VoiceKind.MaleCall, durationMs: 511, action: VoiceAction.ReplaceFlower },
  { id: 'p1_01_洗牌', file: 'p1_01_洗牌.mp3', kind: VoiceKind.Untyped, durationMs: 1167, sound: SystemSound.Shuffle },
  { id: 'p1_03_win', file: 'p1_03_win.mp3', kind: VoiceKind.System, durationMs: 4408, sound: SystemSound.Unknown },
  { id: 'p1_04_duijukaishi', file: 'p1_04_duijukaishi.mp3', kind: VoiceKind.Untyped, durationMs: 3158, sound: SystemSound.RoundStart },
  { id: 'p1_05_给', file: 'p1_05_给.mp3', kind: VoiceKind.System, durationMs: 598, sound: SystemSound.Unknown, note: '系统，牌落下音效' },
  { id: 'p1_07_玩游戏中', file: 'p1_07_玩游戏中.mp3', kind: VoiceKind.Untyped, durationMs: 61103, sound: SystemSound.Unknown },
  { id: 'p1_10_马强徽标', file: 'p1_10_马强徽标.mp3', kind: VoiceKind.Untyped, durationMs: 2003, sound: SystemSound.Badge },
  { id: 'p1_12_向下', file: 'p1_12_向下.mp3', kind: VoiceKind.System, durationMs: 1086, sound: SystemSound.Unknown, note: '胡的时候逻辑牌音效' },
  { id: 'p1_13_hu', file: 'p1_13_hu.mp3', kind: VoiceKind.MaleLine, durationMs: 3368, line: VoiceLine.Chat, note: '男生，胡牌时，台词' },
  { id: 'p1_14_单击用户界面', file: 'p1_14_单击用户界面.mp3', kind: VoiceKind.Untyped, durationMs: 93, sound: SystemSound.UiClick, note: '牌桌以外的按钮界面点击' },
  { id: 'p1_15_玩', file: 'p1_15_玩.mp3', kind: VoiceKind.Untyped, durationMs: 52430, sound: SystemSound.Unknown },
  { id: 'p1_21_选择', file: 'p1_21_选择.mp3', kind: VoiceKind.Untyped, durationMs: 62, sound: SystemSound.UiSelect },
  { id: 'p1_22_成就', file: 'p1_22_成就.mp3', kind: VoiceKind.Untyped, durationMs: 6171, sound: SystemSound.Achievement, note: '成就，胡大牌的时候，result弹出的音效' },
  { id: 'p1_26_paihangbang', file: 'p1_26_paihangbang.mp3', kind: VoiceKind.Untyped, durationMs: 964, sound: SystemSound.Ranking },
  { id: 'p1_27_排序', file: 'p1_27_排序.mp3', kind: VoiceKind.Untyped, durationMs: 32, sound: SystemSound.UiSort },
  { id: 'p1_28_损失', file: 'p1_28_损失.mp3', kind: VoiceKind.Untyped, durationMs: 4936, sound: SystemSound.Penalty, note: '对局结束，result弹出，玩家扣分/损失' },
  { id: 'p1_31_anniu', file: 'p1_31_anniu.mp3', kind: VoiceKind.Untyped, durationMs: 819, sound: SystemSound.UiButton },
  { id: 'p1_34_naozhong', file: 'p1_34_naozhong.mp3', kind: VoiceKind.Untyped, durationMs: 755, sound: SystemSound.Timer },
  { id: 'p1_40_交易', file: 'p1_40_交易.mp3', kind: VoiceKind.Untyped, durationMs: 640, sound: SystemSound.Dice, note: '摇骰子' },
  { id: 'p1_47_7', file: 'p1_47_7.mp3', kind: VoiceKind.MaleLine, durationMs: 1845, line: VoiceLine.Chat },
  { id: 'p1_51_6', file: 'p1_51_6.mp3', kind: VoiceKind.MaleLine, durationMs: 3450, line: VoiceLine.Hurry },
  { id: 'p1_55_蓝', file: 'p1_55_蓝.mp3', kind: VoiceKind.Sfx, durationMs: 522, sound: SystemSound.Unknown, note: '表情，一闷棍音效' },
  { id: 'p1_56_骰子', file: 'p1_56_骰子.mp3', kind: VoiceKind.Sfx, durationMs: 139, sound: SystemSound.Dice, note: '关闭页签' },
  { id: 'p2_31_7', file: 'p2_31_7.mp3', kind: VoiceKind.FemaleLine, durationMs: 1772, line: VoiceLine.Chat },
  { id: 'p2_33_gmover', file: 'p2_33_gmover.mp3', kind: VoiceKind.Sfx, durationMs: 1752, sound: SystemSound.GameOver, note: '结算分数滚动上涨' },
  { id: 'p2_43_2', file: 'p2_43_2.mp3', kind: VoiceKind.MaleLine, durationMs: 3581, line: VoiceLine.Rematch },
  { id: 'p2_44_6', file: 'p2_44_6.mp3', kind: VoiceKind.FemaleLine, durationMs: 2588, line: VoiceLine.Hurry },
  { id: 'p2_45_paizhuangji', file: 'p2_45_paizhuangji.mp3', kind: VoiceKind.Other, durationMs: 673, sound: SystemSound.Unknown, note: '像玻璃杯声音' },
  { id: 'p2_47_托盘', file: 'p2_47_托盘.mp3', kind: VoiceKind.Other, durationMs: 336, sound: SystemSound.Tray, note: '咻的一声' },
  { id: 'p2_48_5', file: 'p2_48_5.mp3', kind: VoiceKind.MaleLine, durationMs: 2297, line: VoiceLine.Praise },
  { id: 'p2_49_10', file: 'p2_49_10.mp3', kind: VoiceKind.MaleLine, durationMs: 2918, line: VoiceLine.Rematch },
  { id: 'p2_50_2', file: 'p2_50_2.mp3', kind: VoiceKind.FemaleLine, durationMs: 2994, line: VoiceLine.Rematch },
  { id: 'p2_51_12', file: 'p2_51_12.mp3', kind: VoiceKind.MaleLine, durationMs: 3014, line: VoiceLine.Disconnect },
  { id: 'p2_52_1', file: 'p2_52_1.mp3', kind: VoiceKind.MaleLine, durationMs: 3746, line: VoiceLine.Chat },
  { id: 'p2_53_5', file: 'p2_53_5.mp3', kind: VoiceKind.FemaleLine, durationMs: 2265, line: VoiceLine.Praise },
  { id: 'p2_54_4', file: 'p2_54_4.mp3', kind: VoiceKind.MaleLine, durationMs: 2518, line: VoiceLine.Leave },
  { id: 'p2_55_11', file: 'p2_55_11.mp3', kind: VoiceKind.FemaleLine, durationMs: 2547, line: VoiceLine.Leave },
  { id: 'p2_56_4', file: 'p2_56_4.mp3', kind: VoiceKind.FemaleLine, durationMs: 2390, line: VoiceLine.Leave },
  { id: 'p2_57_8', file: 'p2_57_8.mp3', kind: VoiceKind.FemaleLine, durationMs: 3113, line: VoiceLine.Chat },
  { id: 'p2_58_3', file: 'p2_58_3.mp3', kind: VoiceKind.FemaleLine, durationMs: 2924, line: VoiceLine.Greet },
  { id: 'p2_59_金碧', file: 'p2_59_金碧.mp3', kind: VoiceKind.Sfx, durationMs: 1527, sound: SystemSound.Unknown, note: '像手机铃声，叮铃' },
  { id: 'p2_60_11', file: 'p2_60_11.mp3', kind: VoiceKind.MaleLine, durationMs: 2068, line: VoiceLine.Leave, note: '台词：离开/告别，开头有噪音看看能不能去掉噪音' },
  { id: 'p3_01_9', file: 'p3_01_9.mp3', kind: VoiceKind.MaleLine, durationMs: 2921, line: VoiceLine.Chat },
  { id: 'p3_02_10', file: 'p3_02_10.mp3', kind: VoiceKind.FemaleLine, durationMs: 3244, line: VoiceLine.Rematch },
  { id: 'p3_03_8', file: 'p3_03_8.mp3', kind: VoiceKind.MaleLine, durationMs: 2532, line: VoiceLine.Chat },
  { id: 'p3_04_12', file: 'p3_04_12.mp3', kind: VoiceKind.FemaleLine, durationMs: 2489, line: VoiceLine.Disconnect },
  { id: 'p3_05_1', file: 'p3_05_1.mp3', kind: VoiceKind.FemaleLine, durationMs: 3406, line: VoiceLine.Chat },
  { id: 'p3_06_9', file: 'p3_06_9.mp3', kind: VoiceKind.FemaleLine, durationMs: 3940, line: VoiceLine.Chat },
  { id: 'p3_07_3', file: 'p3_07_3.mp3', kind: VoiceKind.FemaleLine, durationMs: 2750, line: VoiceLine.Greet },
];

export function voiceCandidates(filter: VoiceFilter): readonly VoiceClip[] {
  return VOICE_CLIPS.filter(
    (clip) =>
      (filter.kind === undefined || clip.kind === filter.kind) &&
      (filter.face === undefined || clip.face === filter.face) &&
      (filter.action === undefined || clip.action === filter.action) &&
      (filter.line === undefined || clip.line === filter.line) &&
      (filter.sound === undefined || clip.sound === filter.sound),
  );
}

/** 随机取一条，保证同一目标多次播放不总是同一条（可用 random 注入固定序列） */
export function pickVoice(filter: VoiceFilter, random: () => number = Math.random): VoiceClip | null {
  const list = voiceCandidates(filter);
  if (list.length === 0) return null;
  return list[Math.min(list.length - 1, Math.floor(random() * list.length))] ?? null;
}

export function voiceUrl(clip: VoiceClip): string {
  return `${VOICE_AUDIO_BASE}${encodeURIComponent(clip.file)}`;
}
