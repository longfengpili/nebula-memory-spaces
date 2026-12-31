// 仅用于脱敏评测。只替换已知的占位符模板，输出仍须经过完整的脱敏和外发检查。
// 真实路径及不认识的模板始终交由原有脱敏器处理。
export function redactWikiSample(value,redact){
  return redact(value.replace(/`memory\/<project_id>\/`/g,'`项目记忆目录`'))
}
