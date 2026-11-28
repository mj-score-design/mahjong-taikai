export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/** 時間をおけば直る失敗か（電波・混雑・メンテナンス）。入力内容のエラーは false */
export function isTemporary(status, data) {
  if (status === 0 || status === 408 || status === 429 || status === 502 || status === 503 || status === 504) return true;
  if (status < 500) return false;
  const code = typeof data === 'object' && data ? String(data.code ?? '') : '';
  // データベースが返した具体的なエラー（入力内容の問題など）はやり直しても同じなので一時的ではない
  if (/^[0-9A-Z]{5}$/.test(code) && !/^(08|53|57|58|XX)/.test(code)) return false;
  return true;
}
