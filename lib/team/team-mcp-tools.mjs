import {reasons} from '../wiki/verification-request.mjs'
import { profileQueryLayers } from '../project-memory.mjs'
export const mcpInspectionTasks = ['match_new','discover_existing','review_existing','recommend_profile']
const workspaceField = { type:'string', description:'指定已登记的工作空间 ID' }
const projectScopeFields = {
  workspace_id:workspaceField,
  work_directory:{ type:'string', description:'已绑定的业务绝对目录。也可同时指定 project_id 和 context_id' },
  project_id:{ type:'string', description:'当前项目 ID' },
  context_id:{ type:'string', description:'当前上下文 ID' }
}
const retiredNamespace = { type:'string', description:'旧库参数已停用，请使用记忆分类或项目范围' }
export const writeScopes = ['personal', 'project']

export function mcpTools(team=false,canReadReviews=!team) {
  const scopeFields = team ? {workspace_id:workspaceField,project_id:projectScopeFields.project_id,context_id:projectScopeFields.context_id} : projectScopeFields
  const navigation={...(team?{
    task_id:{type:'string',description:'登记导航时与本次检索的 task_id 保持一致'},
    layer:{type:'string',enum:['global','personal','workspace','project'],description:'登记导航时与检索返回的 scope.layer 保持一致，个人范围请显式传 personal'}
  }:{}),
    navigation_ref:{type:'string',description:'本次检索的 navigation_ref，团队使用 history_id'},workspace_id:workspaceField,project_id:projectScopeFields.project_id,context_id:projectScopeFields.context_id,
    layered:{type:'boolean'},include_personal:{type:'boolean'},wiki_revision:{type:'string'},offset:{type:'integer',minimum:0}}
  const text={type:'string'}
  const tool=(name,description,fields={},required=[])=>({name,description,inputSchema:{
    type:'object',properties:{...navigation,...fields},required,additionalProperties:false}})
  const reviewTool=(name,description,fields,required=[])=>({name,description,inputSchema:{
    type:'object',properties:{workspace_id:workspaceField,project_id:projectScopeFields.project_id,
      context_id:projectScopeFields.context_id,...fields},required,additionalProperties:false}})
  return [
    ...(canReadReviews?[
      reviewTool('list_reviews','管理员只读查看审核队列，默认待处理，每页 50 条。巡检问题单列在 issues。',{
        kind:text,status:text,offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:100}}),
      reviewTool('get_review','管理员只读查看审核详情及审核记录',{review_id:text},['review_id']),
      reviewTool('get_review_source','管理员只读查看审核来源',{review_id:text},['review_id'])
    ]:[]),
    tool('get_wiki_index','按授权范围浏览已发布的当前主题。按 next_offset 翻页，无需调用模型。'),
    tool('get_wiki_topic','获取子主题和来源，使用来源的 memory_id 读取正文。',{topic_id:text},['topic_id']),
    tool('get_memory','按来源所属范围和 memory_id 读取记忆正文。',{id:text},['id']),
    tool('get_memory_source','读取已授权的来源文档。',{id:text,revision_id:text},['id']),
    tool('get_verification_receipt','读取当前身份和范围的核验回执，使用前检查状态。',{receipt_id:text,layer:text},['receipt_id']),
    {name:'report_memory_input',description:'声明本次实际放入模型的检索结果序号（从 1 开始）。不代表正式采用。',inputSchema:{
      type:'object',additionalProperties:false,properties:{navigation_ref:navigation.navigation_ref,call_id:text,
        citation_positions:{type:'array',description:'实际输入模型的 Wiki 引用序号，从 1 开始',maxItems:100,items:{type:'integer',minimum:1}},
        positions:{type:'array',maxItems:100,items:{type:'integer',minimum:1}}},required:['navigation_ref','call_id','positions']}},
    tool('validate_memory_adoption','校验任务采用的来源、结论和核验回执。单项回执须同时提供 claim_id 和 requirement_id，只可引用该项，不能放行完整任务。',{task_id:text,layer:text,
      items:{type:'array',minItems:1,maxItems:100,items:{type:'object',properties:{memory_id:text,claim:text,claim_id:text,receipt_id:text,requirement_id:text},
        required:['memory_id','claim','receipt_id']}}},['items']),
    tool('verify_wiki_evidence','用户明确要求或已获自主核验授权时使用。先读原文，按主题来源 ID 核对。权限不足不得改用显式调用。',{
      query:text,requirement_id:text,layer:{enum:['personal','workspace','project'],type:'string'},task_id:text,
      proposed_answer:{type:'string',maxLength:1200},reason:{type:'string',enum:reasons},
      source_mode:{type:'string',enum:['strict','preferred']},initiator:{type:'string',enum:['explicit','agent']},source_ids:{type:'array',items:text,maxItems:3}
    },['query']),
    {
      name:'get_inspection_queue',
      description:'查看已授权星域实例的 AI 巡检队列。返回待处理、处理中、失败和待审核数量。',
      inputSchema:{ type:'object',properties:{},additionalProperties:false },
      annotations:{ readOnlyHint:true,openWorldHint:false }
    },
    {
      name:'claim_inspection_task',
      description:'在用户明确要求处理巡检任务时，领取一项已授权的关系巡检或画像推荐。返回任务类型、范围、记忆证据和领取凭证。',
      inputSchema:{ type:'object',additionalProperties:false,properties:{
        capabilities:{type:'array',minItems:1,uniqueItems:true,items:{type:'string',enum:mcpInspectionTasks},
          description:'可处理的任务类型，省略时可领取所有类型'}
      } },
      annotations:{ destructiveHint:false,idempotentHint:false,openWorldHint:false }
    },
    {
      name:'submit_inspection_result',
      description:'提交一项已领取任务的判断、跳过或重试结果。建议由星域人工审核。',
      inputSchema:{ type:'object',additionalProperties:false,required:['id','lease'],properties:{
        id:{ type:'string',description:'已领取的任务编号' },
        lease:{ type:'string',description:'该次领取凭证' },
        retry:{ type:'boolean',description:'执行中断时请求重试' },
        result:{ oneOf:[
          {type:'object',required:['skip'],additionalProperties:false,properties:{skip:{const:true}}},
          {type:'object',required:['reason','quote'],additionalProperties:false,properties:{
            reason:{type:'string',maxLength:600},quote:{type:'string',maxLength:600}
          }},
          {type:'object',required:['action','type','reason','quotes'],additionalProperties:false,properties:{
            action:{type:'string',enum:['add','keep','replace','remove']},
            type:{type:'string',enum:['same','difference','reference','related','update']},
            reason:{type:'string',maxLength:1200},
            quotes:{type:'object',required:['from','to'],additionalProperties:false,properties:{
              from:{type:'string',maxLength:600},to:{type:'string',maxLength:600}
            }}
          }}
        ] }
      }},
      annotations:{ destructiveHint:false,idempotentHint:true,openWorldHint:false }
    },
    {
      name: 'search_memories',
      description: '按全库、个人、空间、项目或已绑定目录上下文检索，返回 HTTP 搜索的完整结构化结果。先读 verification，disputed 时禁止采用争议口径，required 时须取得充分原文证据，未授权不得调用模型。',
      inputSchema: {
        type: 'object',
        properties: {
          ...scopeFields, task_id:text,track_usage:{type:'boolean',description:'返回本次输入回执所需的检索凭据'}, include_wiki_index:{type:'boolean'},wiki_revision:text, scope:{type:'string',enum:['global','personal','workspace','project','context']},
          limit:{type:'number',description:'兼容旧调用的数量上限，优先使用 top_k'},...(team ? {} : {namespace:retiredNamespace}),
          query: { type: 'string' }, version: { type: 'string' },
          as_of: { type: 'string', description: '在指定 YYYY-MM-DD 业务时点有效的口径' },
          query_context:{type:'string',description:'上一轮返回的 next_context，限同一会话和授权范围'},
          session_id:{type:'string'},domains:{type:'string',description:'多个领域以逗号分隔'},
          knowledge_types:{type:'string',description:'多个用途以逗号分隔'},intent:{type:'string'},explain:{type:'boolean'},
          known_at: { type: 'string', description: '截至带时区的 ISO 8601 时间已收录的记忆版本' },
          recent: { type: 'boolean', description: '在同一业务层级内优先最近收录的相关记忆' },
          updated_after: { type: 'string', description: '只检索该 ISO 8601 时间起正式更新的条目' },
          mode: { type: 'string', enum: ['hybrid', 'lexical'], description: '四路召回或原有词法检索' },
          layered: { type: 'boolean', description: '检索当前项目、关联场景和空间记忆' },
          include_personal: { type: 'boolean', description: '分层检索时同时查看个人方法' },
          top_k: { type: 'integer', minimum: 1, maximum: 30 }
        },
        required: ['query']
      }
    },
    {
      name:'get_applicable_profiles',
      description:'按个人、空间或项目读取适用画像。项目可选目录上下文，默认分别返回一层、两层或三层。',
      inputSchema:{
        type:'object',
        properties:{
          ...scopeFields,
          scope:{ type:'string',enum:Object.keys(profileQueryLayers),description:'画像查询范围' },
          layer:{ type:'string',enum:profileQueryLayers.project,description:'可选，仅展示所选范围内的一层画像' }
        },
        required:['scope']
      }
    },
    {
      name:'create_profile',
      description:team ? '在已授权的个人、空间或项目层级创建文本画像。' : '向个人画像库写入一条文本画像。',
      inputSchema:{type:'object',additionalProperties:false,properties:{
        ...(team ? {workspace_id:workspaceField,project_id:projectScopeFields.project_id} : {}),
        layer:team ? {type:'string',enum:['personal','workspace','project']} : {const:'personal'},source_type:{const:'text'},title:{type:'string'},text:{type:'string'},
        tags:{type:'array',items:{type:'string'}},importance:{type:'number',minimum:0,maximum:1}
      },required:['layer','source_type','title','text']}

    },
    {
      name:'submit_memory',
      description:'比对已有口径并提交记忆。业务知识需要项目授权，新候选由星域审核；相似个人知识可确认后重提。',
      inputSchema:{
        type:'object',
        properties:{
          ...scopeFields,
          scope:{ type:'string', enum:team ? ['personal','workspace','project'] : writeScopes },
          text:{ type:'string', description:'要记住的内容' },
          title:{ type:'string', description:'个人知识或业务知识的标题' },
          applicability:{ type:'string', description:'业务知识的适用范围' },
          concept_key:{ type:'string', description:'业务知识概念标识，使用字母、数字、下划线或连字符' },
          confirm_comparison:{ type:'string', description:'用户确认按新条目保存个人知识后，传入上次回执的 comparison.fingerprint' },
          ...(team ? {} : {namespace:retiredNamespace})
        },
        required:['scope', 'text']
      }
    },
    {
      name:'get_memory_stats',
      description:'统计星云当前可见目录的条目和关系。',
      inputSchema:{ type:'object', properties:{ workspace_id:workspaceField, ...(team ? {} : {namespace:retiredNamespace}) } }
    }
  ]
}
