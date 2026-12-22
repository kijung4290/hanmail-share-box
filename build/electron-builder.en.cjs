// 영어판 설치 파일 설정. 공통 값은 package.json의 build를 그대로 쓴다.
const { build } = require('../package.json');

module.exports = {
  ...build,
  appId: 'kr.iljallab.PostOfficeEN',
  productName: 'Iljallab Post Office',
  // name이 설치 폴더와 업데이트 캐시 폴더 이름이 되므로 한글판과 달라야 한다
  extraMetadata: {
    name: 'iljallab-post-office-en',
    description: 'Iljallab Post Office: local email, document viewer and correspondence register',
  },
  // 한글판 결과(release/)와 win-unpacked가 겹치지 않게 따로 둔다
  directories: { ...build.directories, output: 'release/en' },
  files: ['package.json', { from: 'dist-en', to: '.', filter: ['**/*', '!package.json'] }],
  win: { ...build.win, executableName: 'IljallabPostOfficeEN' },
  nsis: {
    ...build.nsis,
    artifactName: 'IljallabPostOffice-EN-Setup-${version}.${ext}',
    shortcutName: 'Iljallab Post Office',
    uninstallDisplayName: 'Iljallab Post Office',
  },
  // latest.yml(한글판)과 섞이지 않도록 latest-en.yml을 따로 만든다
  publish: { ...build.publish, channel: 'latest-en' },
};
