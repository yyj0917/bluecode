import { Command } from 'commander';
import { runInit } from './commands/init.js';
import { runPush } from './commands/push.js';
import { runUi } from './commands/ui.js';

const program = new Command();

program.name('bluecode').description('AI-powered code review CLI').version('0.1.0');

program
  .command('init')
  .description('.bluecode/ 폴더 초기화 및 기본 템플릿 생성')
  .option('-f, --force', '기존 .bluecode/ 폴더가 있어도 재초기화 (config.json 보존)')
  .action(async (options: { force?: boolean }) => {
    await runInit(options, process.cwd());
  });

program
  .command('push')
  .description('코드 리뷰 워크플로우를 실행하고 선택적으로 Draft PR을 생성')
  .option('--pr', 'PR 자동 생성')
  .option('--dry-run', '실제 API 호출 없이 흐름만 확인')
  .option('--verbose', '상세 로그')
  .action(async (options: { pr?: boolean; dryRun?: boolean; verbose?: boolean }) => {
    await runPush(options);
  });

program
  .command('ui')
  .description('웹 대시보드를 localhost에서 실행')
  .option('-p, --port <number>', '포트 번호', '3000')
  .action(async (options: { port?: string }) => {
    await runUi({
      port: Number(options.port) || 3000,
    });
  });

program.parse();
