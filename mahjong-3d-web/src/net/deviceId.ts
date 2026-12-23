import { createUuid } from './randomId';

const USER_ID_STORAGE_KEY = 'mahjong3d.userId.v1';

/** 设备级用户标识：同一浏览器（含多个标签页）共用，用于识别重连与限制单房间。 */
export function getDeviceUserId(): string {
  try {
    const saved = window.localStorage.getItem(USER_ID_STORAGE_KEY);
    if (saved && saved.trim()) return saved.trim();
  } catch {
    // ignore storage errors
  }
  const id = `u-${createUuid()}`;
  try {
    window.localStorage.setItem(USER_ID_STORAGE_KEY, id);
  } catch {
    // ignore storage errors
  }
  return id;
}
