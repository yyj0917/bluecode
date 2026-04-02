import { existsSync, accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import { prompt } from '../utils/prompt.js';
import { ensureDir, writeFileSafe, isGitRepo, appendToGitignore } from '../utils/fs.js';
import { info, success, warn, error, hint, spinner } from '../utils/logger.js';
import { bluecodeMdTemplate } from '../templates/bluecode-md.js';
import { typescriptRulesTemplate } from '../templates/typescript-rules.js';
import { docsReadmeTemplate } from '../templates/docs-readme.js';
import { reviewFlowTemplate } from '../templates/review-flow.js';
import { configJsonTemplate } from '../templates/config.js';

interface InitOptions {
  force?: boolean;
}

export async function runInit(options: InitOptions, testCwd?: string): Promise<void> {
  const cwd = testCwd || process.cwd();
  const bluecodePath = join(cwd, '.bluecode');

  // 1. 쓰기 권한 확인
  try {
    accessSync(cwd, constants.W_OK);
  } catch {
    error('현재 디렉토리에 쓰기 권한이 없습니다.');
    process.exit(1);
    return;
  }

  // 2. 기존 초기화 여부 확인
  if (existsSync(bluecodePath)) {
    if (!options.force) {
      warn('.bluecode/ 폴더가 이미 존재합니다. --force 플래그로 재초기화할 수 있습니다.');
      process.exit(0);
      return;
    }

    // --force: 확인 프롬프트
    const answer = await prompt(
      '\n⚠ .bluecode/ 폴더가 이미 존재합니다.\n  config.json은 보존하고 나머지 파일을 재생성합니다.\n  계속하시겠습니까? (y/N) ',
    );
    if (answer.toLowerCase() !== 'y') {
      info('취소되었습니다.');
      process.exit(0);
      return;
    }
  }

  const spin = spinner('.bluecode/ 초기화 중...');

  try {
    // 3. 폴더 구조 생성
    await ensureDir(join(bluecodePath, 'rules'));
    await ensureDir(join(bluecodePath, 'docs'));
    await ensureDir(join(bluecodePath, 'skills'));
    await ensureDir(join(bluecodePath, 'workflows'));

    // 4. 템플릿 파일 쓰기 (--force 시 config.json만 스킵)
    await writeFileSafe(join(bluecodePath, 'BLUECODE.md'), bluecodeMdTemplate);
    await writeFileSafe(join(bluecodePath, 'rules', 'typescript.md'), typescriptRulesTemplate);
    await writeFileSafe(join(bluecodePath, 'docs', 'README.md'), docsReadmeTemplate);
    await writeFileSafe(join(bluecodePath, 'workflows', 'review-flow.json'), reviewFlowTemplate);

    const configPath = join(bluecodePath, 'config.json');
    if (!options.force || !existsSync(configPath)) {
      await writeFileSafe(configPath, configJsonTemplate);
    }

    // 5. .gitignore 패치
    if (isGitRepo(cwd)) {
      await appendToGitignore(cwd, '.bluecode/config.json');
    } else {
      warn('Git 저장소가 아닙니다. .gitignore 설정을 건너뜁니다.');
    }

    spin.succeed('.bluecode/ 초기화 완료');
  } catch (err) {
    spin.fail('초기화 실패');
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('ENOSPC')) {
      error('디스크 공간이 부족합니다.');
    } else {
      error(`오류: ${message}`);
    }
    process.exit(1);
    return;
  }

  // 6. 완료 메시지
  console.log('');
  success('.bluecode/ 구조 생성 완료:');
  info('  .bluecode/');
  info('  ├── BLUECODE.md');
  info('  ├── rules/typescript.md');
  info('  ├── docs/README.md');
  info('  ├── workflows/review-flow.json');
  info('  └── config.json');
  console.log('');
  hint('BLUECODE.md를 편집해서 팀 컨텍스트를 추가하세요');
  hint('config.json에 API 키를 설정하세요');
  hint('ANTHROPIC_API_KEY 환경변수 사용을 권장합니다');
}
