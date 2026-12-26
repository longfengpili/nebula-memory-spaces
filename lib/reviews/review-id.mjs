export const scopeKeys = ['workspace_id','project_id','context_id']

export function typedReviewId(type, item) {
  const key = [...scopeKeys.map(name=>item[name] || null),item.id]
  return type + ':' + Buffer.from(JSON.stringify(key)).toString('base64url')
}
