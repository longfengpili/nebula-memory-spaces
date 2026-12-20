// 手编双来源样本，每组两份资料互为干扰。全库一起检索，不把领域名传入排序器。
import assert from 'node:assert/strict'
import { buildLexicalIndex } from '../lib/recall/project-lexical.mjs'
import { projectRecallIntent, recallProject } from '../lib/recall/project-recall.mjs'

const pairs=[
  ['数据分析',
    ['日报核心指标定义','DAU 统计当日发生有效事件的独立用户。','日活跃用户数怎么算'],
    ['日报数字对账步骤','DAU 与日志不一致时，先看日期边界，再取用户差集。','日活对不上怎么排查']],
  ['软件工程',
    ['证书轮换操作手册','先安装新证书，校验新链后再下线旧版。','证书轮换步骤'],
    ['证书轮换事故复盘','上次没有刷新长连接，导致部分节点仍用旧证书。','上次证书轮换事故']],
  ['人工智能',
    ['模型网关限流规则','推理请求按租户隔离并限制并发。','模型网关限流'],
    ['模型网关故障排查','请求超时先核验队列长度和推理耗时。','模型网关故障怎么排查']],
  ['产品管理',
    ['灰度发布计划','下周先开放邀请名单，再逐批扩量。','灰度发布计划'],
    ['灰度发布回滚步骤','错误率超标先关闭入口，恢复旧配置。','灰度发布回滚怎么做']],
  ['设计创意',
    ['移动端配色偏好','小屏界面喜欢低饱和背景，主按钮保留对比色。','移动端配色有什么要求'],
    ['移动端配色检查流程','在暗色模式检查图标和文字对比度。','移动端配色怎么检查']],
  ['游戏',
    ['新手关卡难度规则','前三关给出示范，不安排倒计时。','新手关卡难度'],
    ['新手关卡试玩复盘','测试玩家在转角找不到道具出口。','新手关卡试玩']],
  ['商业经营',
    ['渠道投放预算','首批只投搜索，按周评估获客成本。','渠道投放预算'],
    ['渠道投放结算对账','逐笔比对账单折扣与实际扣款。','渠道投放结算怎么核验']],
  ['组织管理',
    ['招聘面试流程','先做作品讲解，再进行团队面谈。','招聘面试流程'],
    ['招聘面试评价模板','分别记录技能、沟通和风险证据。','面试评价模板']],
  ['财务投资',
    ['家庭预算分摊规则','共同费用按约定比例分摊。','家庭预算分摊'],
    ['家庭预算月末核验','对照银行卡流水，排除账户间转账。','家庭预算月末怎么核验']],
  ['学习教育',
    ['日语听力学习计划','早晨精听十分钟，周末复述。','日语听力学习安排'],
    ['日语听力考试复盘','上次因为连读漏掉时间表达。','上次日语听力考试']],
  ['科学研究',
    ['盲测实验分组方法','由未参与观测的同事随机分组。','盲测实验分组方法'],
    ['盲测实验记录模板','填写样品号、环境和观测结果。','盲测实验记录模板']],
  ['写作表达',
    ['演讲开场偏好','喜欢从读者熟悉的场景切入。','演讲开场偏好是什么'],
    ['演讲开场排练步骤','录音再计时，压缩第一段。','演讲开场排练步骤']],
  ['健康运动',
    ['跑步训练计划','周二间歇跑，周末轻松跑。','跑步训练计划'],
    ['跑步训练复盘','上次前半程配速过快。','上次跑步训练复盘']],
  ['日常生活',
    ['旅行住宿偏好','优先靠近车站且有洗衣设施的酒店。','旅行住宿有什么要求'],
    ['旅行住宿退订流程','在订单页检查免费取消期限。','旅行住宿退订怎么操作']],
  ['人际家庭',
    ['家庭聚会安排','周末在公园野餐。','家庭聚会计划'],
    ['家庭聚会采购清单','准备饮料、纸巾和野餐垫。','聚会采购清单']],
  ['个人成长',
    ['阅读习惯养成方法','把书放在床头，每天读两页。','阅读习惯养成'],
    ['阅读习惯年度复盘','上次出差期间没有带书。','阅读习惯年度复盘']]
]
const empty=['深海潜水装备','沙漠观星路线','山地自行车刹车','邮票鉴定','古琴调弦','宠物寄养','旧衣捐赠','量子隧穿']
const pages=pairs.flatMap(([domain,...items],group)=>items.map(([title,definition,query],i)=>({
  title,definition,query,scope:'',level:'project',concept_key:'case'+group+i,
  path:domain+i,versions:[],confirmed_at:'2026-01-01'
})))
const index=buildLexicalIndex(pages)
function evaluate(universal){
  const search=query=>recallProject(index,pages,pages,projectRecallIntent({query}),[],pages,{universal})
    .hits.slice(0,5).map(hit=>hit.page.path)
  const ranks=pages.map(page=>search(page.query).indexOf(page.path)+1)
  const result={universal,domains:pairs.length,questions:ranks.length,first:ranks.filter(n=>n===1).length,
    top5:ranks.filter(Boolean).length,misses:pages.filter((_,i)=>!ranks[i]).map(p=>p.path),
    extra:empty.filter(q=>search(q).length)}
  console.log(JSON.stringify(result))
  return result
}
const baseline=evaluate(false)
const candidate=evaluate(true)
assert.equal(new Set(pairs.map(p=>p[0])).size,16)
assert.ok(candidate.first>=baseline.first && candidate.top5>=baseline.top5)
assert.equal(candidate.first,pages.length)
assert.equal(candidate.extra.length,0)
