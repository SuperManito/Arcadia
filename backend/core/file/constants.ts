import { APP_FILE_PATH } from '../type'

// 底层Shell已适配可执行代码文件类型的后缀
export const canRunCodeFileExtList = [
  'js',
  'mjs',
  'cjs',
  'py',
  'ts',
  'mts',
  'cts',
  'go',
  'lua',
  'rb',
  'rs',
  'pl',
  'c',
  'sh',
]

// 目录类接口默认不展示的路径，仅影响展示，不限制访问
export const defaultHiddenPaths = [APP_FILE_PATH.CLI_CONFIG]

// 递归遍历时跳过依赖目录，避免大量无关文件影响性能
export const dependencyRegExp = /(node_modules)/

// 全局过滤正则
export const excludeRegExp = /(user\.session)|(bot\.session)|(\.cache$)|(\.check$)|(\.git$)|(\.tmp$)|(__pycache__$)|(\.cargo$)|(\.bundle$)|(\.gem$)|(__MACOSX\/)|(\.rbc$)|(\.luac$)|(\.o$)|(\.a$)|(\.dll$)|(\.exe$)|(\.out$)|(\.pyc$)|(\.class$)|(\.elc$)|(\.beam$)|(\.hi$)|(\.dSYM\/)|(\.ipynb_checkpoints\/)|(\.rustup\/)|(\.cargo-cache\/)|(\.luarocks\/)|(\.rbenv\/)|(\.rvm\/)|(\.cabal\/)|(\.stack-work\/)|(\.perl\/)/
