import { api, toast } from '../../shared/common.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const PICKER_TYPES = [
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/x-hwp', 'application/vnd.hancom.hwp', 'application/haansofthwp',
  'application/hwp+zip', 'application/vnd.hancom.hwpx', 'application/x-hwpx',
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.spreadsheet',
  'application/vnd.google-apps.presentation',
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/svg+xml', 'image/vnd.adobe.photoshop',
  // Drive sometimes classifies HWP/HWPX as binary. The API checks extensions.
  'application/octet-stream',
].join(',');

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      reject(new Error('Google 드라이브를 불러올 수 없습니다'));
    };
    document.head.appendChild(script);
  });
}

let pickerReady;
function loadPicker() {
  pickerReady ??= loadScript('https://apis.google.com/js/api.js').then(() => new Promise((resolve, reject) => {
    const fail = () => reject(new Error('Google 파일 선택기를 불러올 수 없습니다'));
    window.gapi.load('picker', { callback: resolve, onerror: fail, ontimeout: fail, timeout: 10000 });
  })).catch((error) => {
    pickerReady = undefined;
    throw error;
  });
  return pickerReady;
}

export async function prepareDrive() {
  const { drive } = await api('/api/auth/config');
  if (drive) await loadScript('https://accounts.google.com/gsi/client');
  return drive;
}

let busy = false;
export async function withDriveToken(config, action) {
  if (busy) return;
  busy = true;
  try {
    // Request the token directly from the click handler so the popup can open.
    const token = await new Promise((resolve, reject) => {
      const fail = () => reject(new Error('Google 드라이브 인증을 완료하지 못했습니다'));
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: config.clientId,
        scope: SCOPE,
        include_granted_scopes: false,
        callback: (response) => response.access_token ? resolve(response.access_token) : fail(),
        error_callback: (error) => error.type === 'popup_closed' ? resolve(null) : fail(),
      });
      client.requestAccessToken({ prompt: '' });
    });
    if (token) await action(token);
  } finally {
    busy = false;
  }
}

export async function importDrive(config, token) {
  await loadPicker();
  const picker = window.google.picker;
  const fileId = await new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.DOCS)
      .setMode(picker.DocsViewMode.LIST)
      .setIncludeFolders(true)
      .setMimeTypes(PICKER_TYPES);
    const dialog = new picker.PickerBuilder()
      .addView(view)
      .setDeveloperKey(config.apiKey)
      .setAppId(config.appId)
      .setOAuthToken(token)
      .setOrigin(location.origin)
      .setLocale('ko')
      .setTitle('Google 드라이브에서 가져오기')
      .setCallback((data) => {
        if (data.action !== picker.Action.PICKED && data.action !== picker.Action.CANCEL) return;
        dialog.dispose();
        resolve(data.action === picker.Action.PICKED ? data.docs?.[0]?.id : null);
      })
      .build();
    dialog.setVisible(true);
  });
  if (!fileId) return null;
  toast('Google 드라이브에서 가져오는 중…');
  return api('/api/files/drive/import', {
    method: 'POST', body: { drive_file_id: fileId, access_token: token },
  });
}

export async function saveDrive(id, token) {
  toast('Google 드라이브에 저장 중…');
  const { drive_file_id: driveId, webViewLink } = await api(`/api/files/${id}/drive/save`, {
    method: 'POST', body: { access_token: token },
  });
  const link = document.createElement('a');
  link.href = `https://drive.google.com/open?id=${encodeURIComponent(driveId)}`;
  try {
    const url = new URL(webViewLink);
    if (url.protocol === 'https:' && ['drive.google.com', 'docs.google.com'].includes(url.host)) link.href = url.href;
  } catch {}
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Drive에서 열기';
  toast('Google 드라이브에 저장했습니다. ', 'ok', [], document.body, link);
}
