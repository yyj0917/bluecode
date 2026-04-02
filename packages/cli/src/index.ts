import { Command } from 'commander';
import { runInit } from './commands/init.js';

const program = new Command();

program.name('bluecode').description('AI-powered code review CLI').version('0.1.0');

program
  .command('init')
  .description('.bluecode/ 폴더 초기화 및 기본 템플릿 생성')
  .option('-f, --force', '기존 .bluecode/ 폴더가 있어도 재초기화 (config.json 보존)')
  .action(async (options: { force?: boolean }) => {
    await runInit(options, process.cwd());
  });

program.parse();
