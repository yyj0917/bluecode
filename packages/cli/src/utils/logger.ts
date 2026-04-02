import chalk from 'chalk';
import ora from 'ora';

export const info = (msg: string): void => console.log(chalk.blue(msg));
export const success = (msg: string): void => console.log(chalk.green(msg));
export const warn = (msg: string): void => console.log(chalk.yellow(msg));
export const error = (msg: string): void => console.log(chalk.red(msg));
export const hint = (msg: string): void => console.log(chalk.gray(msg));

export const spinner = (text: string) => {
  const s = ora(text);
  s.start();
  return s;
};