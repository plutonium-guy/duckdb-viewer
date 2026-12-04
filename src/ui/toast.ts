let host: HTMLDivElement | null = null;

export function showToast(message: string, kind: 'info' | 'error' = 'info', ms = 5000): void {
  if (!host) {
    host = document.createElement('div');
    host.className = 'toasts';
    document.body.append(host);
  }
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = message;
  host.append(t);
  setTimeout(() => t.remove(), ms);
}
