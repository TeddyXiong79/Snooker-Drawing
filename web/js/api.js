export async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const requestHeaders = { ...headers };
  if (method !== 'GET' && method !== 'HEAD') requestHeaders['X-JW-Request'] = '1';
  const options = { method, headers: requestHeaders };
  if (body !== undefined) {
    if (raw) {
      options.body = body;
    } else {
      requestHeaders['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
  }
  const response = await fetch(path, options);
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch (_) { /* not JSON */ }
  }
  if (!response.ok) {
    const error = new Error((data && data.error && data.error.message) || `请求失败（${response.status}）`);
    error.code = data && data.error ? data.error.code : 'http_error';
    error.status = response.status;
    throw error;
  }
  return data;
}

export function $(id) {
  return document.getElementById(id);
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

let toastTimer = null;
export function toast(message, ms = 2800) {
  const box = $('toast');
  if (!box) return;
  clearTimeout(toastTimer);
  box.textContent = message;
  box.hidden = false;
  toastTimer = setTimeout(() => { box.hidden = true; }, ms);
}

export function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

export function phaseName(phase) {
  return phase === 'draft' ? '准备中' : phase === 'running' ? '抽签中' : phase === 'paused' ? '已停止' : '已完成';
}
