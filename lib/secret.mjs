// 저장용 비밀값 암호화. Electron 앱은 시작할 때 safeStorage(Windows 계정 암호화)를 연결한다.
// 연결하지 않은 Node 스크립트 실행에서는 예전처럼 평문으로 저장한다.
const PREFIX = 'enc:v1:';
let codec = null;

export function setSecretCodec(next) {
  codec = next;
}

export function isEncryptedSecret(stored) {
  return typeof stored === 'string' && stored.startsWith(PREFIX);
}

export function encryptSecret(plain) {
  if (!plain || !codec) return plain || '';
  const stored = PREFIX + codec.encrypt(plain);
  if (decryptSecret(stored) !== plain) throw new Error('비밀번호를 암호화하지 못했습니다.');
  return stored;
}

// 다른 PC·다른 Windows 계정에서 복사해 온 값은 풀 수 없으므로 빈 값(다시 입력)으로 처리한다
export function decryptSecret(stored) {
  if (!isEncryptedSecret(stored)) return stored || '';
  if (!codec) return '';
  try {
    return codec.decrypt(stored.slice(PREFIX.length));
  } catch {
    return '';
  }
}
