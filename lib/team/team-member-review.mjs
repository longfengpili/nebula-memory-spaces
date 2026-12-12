// 审核授权由已认证的管理会话决定，成员的业务授权不包含审核权。
export function requireReviewAdmin(principal) {
  if (principal?.isAdmin !== true) throw Object.assign(new Error('需要管理员权限'), {httpStatus:403})
}
