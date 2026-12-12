#!/usr/bin/env node

const usage = `用法：node bin/nebula.mjs <命令> [选项]
  serve [--rotate-setup-code | --reset-admin-from-file <路径> | --restore-backup]
  mcp
  inspect <命令> [选项]（使用 inspect --help 查看巡检命令）
  project <命令> [选项]（使用 project --help 查看项目命令）`

const [command, ...args] = process.argv.slice(2)
try {
  if (!command || command === '--help' || command === 'help') console.log(usage)
  else if (command === 'serve') {
    const { runServerCli } = await import('../lib/runtime/server-cli.mjs')
    runServerCli(args)
  } else if (command === 'mcp') {
    if (args.length) throw new Error('MCP stdio 不接受额外参数')
    const { runStdio } = await import('../lib/mcp/stdio.mjs')
    await runStdio()
  } else if (command === 'inspect') {
    const { runInspectionCli } = await import('../lib/inspection/client.mjs')
    await runInspectionCli(args)
  } else if (command === 'project') {
    const { runProjectCli } = await import('../lib/projects/project-cli.mjs')
    runProjectCli(args)
  } else {
    throw new Error('未知命令，请使用 --help 查看可用命令')
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
