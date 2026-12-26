import i18n from "@/lib/i18n";

const zh = {
  mediaBusy:"正在处理其他素材，请稍后再试。",
  title:"创作画布", back:"返回编程", untitled:"新画布", newBoard:"新建画布", rename:"重命名", removeBoard:"删除画布",
  boardName:"画布名称", confirmDelete:"删除当前画布？素材与生成记录将保留。", saved:"本机已保存",
  saveError:"本地保存失败。请腾出存储空间并重试，暂停提交新任务。", damaged:"画布数据无法读取，已保留原数据并暂停修改。",
  retry:"重试", close:"关闭", cancel:"取消", add:"添加到画布", addPrompt:"添加提示词", addImage:"添加图片节点", addVideo:"添加视频节点",
  prompt:"提示词", image:"图片", video:"视频", audio:"音频", music:"音乐", asset:"素材", group:"编组", ungroup:"取消编组",
  promptHint:"描述画面、构图、光线或运动…", extra:"补充描述", reference:"参考图", noPrompt:"请填写提示词", missing:"请先生成已连接的图片，或断开这条连线。",
  inputHint:"连接左侧输入点，引用上游提示词或图片。", combined:"本次发送的提示词", addRef:"导入参考图",
  model:"模型", billing:"计费分组", size:"尺寸", resolution:"清晰度", duration:"时长（秒）", aspect:"画幅", fee:"费用预估",
  confirm:"确认并生成", generate:"生成", again:"再次生成", paid:"提交付费生成任务", privacy:"确认后将发送以上提示词、参数和所选参考图。实际扣费以 Vand 账单为准。",
  empty:"暂无内容", loading:"正在读取模型广场…", noModels:"当前授权没有可用的媒体模型。请在账户中心调整分组。", chooseGroup:"选择已授权分组",
  noDefault:"没有授权「多媒体-特价」。请手动选择计费分组，或在账户中心调整授权。",
  unavailable:"原分组或模型不再可用，请重新选择。", chooseModel:"选择模型", unavailableKind:"当前分组没有适用于此操作的模型。",
  catalogError:"无法读取模型，请检查连接后刷新。", refresh:"刷新模型", models:"模型目录", catalogOnly:"仅展示模型目录",
  limits:"需 {{min}} 至 {{max}} 张参考图，当前 {{count}} 张。", tooLong:"合并后的提示词超过 4000 字。", params:"生成参数",
  import:"导入素材", export:"另存为", library:"素材库", prompts:"提示词库", savePrompt:"收藏提示词", history:"生成记录", use:"使用", remove:"删除",
  undo:"撤销", redo:"重做", copy:"复制", paste:"粘贴", duplicate:"创建副本", fit:"适应画布", zoomIn:"放大", zoomOut:"缩小",
  reconnect:"正在恢复连接", queued:"排队中", sending:"提交中", running:"生成中", expired:"任务已过期", completed:"已完成",
  failed:"操作失败，请检查模型及参数。", uncertain:"受理状态未知，请先核对用量，避免重复扣费。",
  access:"分组或授权不可用，请检查设备授权。", funds:"可用余额不足。", limit:"请求过于频繁，稍后再试。", large:"文件超出大小限制。", invalid:"参数或素材格式不受支持。",
  readError:"无法读取本地素材。", busy:"此画布有未完成的任务。", result:"查看结果", disconnect:"断开连线", restore:"按原参数新建节点",
  pick:"选择节点编辑参数，或从工具栏添加内容。", importHint:"导入本地图片或 MP4 视频。图片可连到生成节点。", preview:"预览",
  local:"仅存本机", referenceTip:"拖动节点两侧的连接点进行连线。按住 Shift 框选，滚轮缩放。", emptyCanvas:"添加提示词、图片或视频开始创作",
  historyHint:"重试会创建新的付费任务，先检查上一笔用量。", deleteHistory:"移除记录", noMatch:"此任务使用的模型当前不可用。",
  linkMissing:"未能恢复原参考图。", clear:"清空", ready:"待生成", useImage:"用作视频参考", badInput:"请先选择可用的分组和模型。"
};
const en:typeof zh = {
  mediaBusy:"Busy processing other media. Try again shortly.",
  title:"Creative canvas",back:"Back to code",untitled:"New canvas",newBoard:"New canvas",rename:"Rename",removeBoard:"Delete canvas",boardName:"Canvas name",
  confirmDelete:"Delete this canvas? Assets and job history will be kept.",saved:"Saved locally",saveError:"Local save failed. Free up space and retry before submitting new jobs.",damaged:"Cannot read this canvas. Your original data is preserved. Editing is paused.",
  retry:"Retry",close:"Close",cancel:"Cancel",add:"Add to canvas",addPrompt:"Add a prompt",addImage:"Add an image node",addVideo:"Add a video node",
  prompt:"Prompt",image:"Image",video:"Video",audio:"Audio",music:"Music",asset:"Asset",group:"Group",ungroup:"Ungroup",promptHint:"Describe the scene, lighting or motion…",
  extra:"Additional prompt",reference:"Reference",noPrompt:"Enter a prompt",missing:"Generate the connected image first, or remove the connection.",
  inputHint:"Connect the left handle to a prompt or image.",combined:"Prompt to send",addRef:"Import reference",
  model:"Model",billing:"Billing group",size:"Size",resolution:"Resolution",duration:"Duration (s)",aspect:"Aspect ratio",fee:"Estimated cost",
  confirm:"Confirm and generate",generate:"Generate",again:"Generate again",paid:"Submit a paid job",privacy:"This sends the prompt, parameters and selected references. Final charges appear in Vand billing.",
  empty:"Nothing here yet",loading:"Loading model catalog…",noModels:"No media models available. Adjust groups in your account.",chooseGroup:"Select an authorized group",
  noDefault:"Media Special is not authorized. Select a group or adjust your account authorization.",unavailable:"Previous group or model unavailable. Select again.",
  chooseModel:"Select model",unavailableKind:"No supported model for this action in this group.",catalogError:"Cannot load models. Check your connection and refresh.",refresh:"Refresh models",models:"Model catalog",catalogOnly:"Catalog only",
  limits:"Requires {{min}}–{{max}} reference images, currently {{count}}.",tooLong:"Combined prompt exceeds 4,000 characters.",params:"Generation settings",
  import:"Import media",export:"Save as",library:"Assets",prompts:"Prompts",savePrompt:"Save prompt",history:"Jobs",use:"Use",remove:"Delete",
  undo:"Undo",redo:"Redo",copy:"Copy",paste:"Paste",duplicate:"Duplicate",fit:"Fit canvas",zoomIn:"Zoom in",zoomOut:"Zoom out",
  reconnect:"Reconnecting",queued:"Queued",sending:"Submitting",running:"Generating",expired:"Expired",completed:"Completed",
  failed:"Operation failed. Check model and settings.",uncertain:"Submission unconfirmed. Check usage before submitting again.",
  access:"Group or authorization unavailable. Check device access.",funds:"Insufficient balance.",limit:"Rate limited. Retry later.",large:"File too large.",invalid:"Unsupported parameters or file type.",
  readError:"Cannot read local asset.",busy:"This canvas has active jobs.",result:"View result",disconnect:"Disconnect",restore:"New node with these settings",
  pick:"Select a node to edit it or add one from the toolbar.",importHint:"Import local images or MP4 videos. Images can connect to generation nodes.",preview:"Preview",
  local:"Local only",referenceTip:"Drag handles to connect. Shift-drag to select. Scroll to zoom.",emptyCanvas:"Add a prompt, image or video to begin",
  historyHint:"A new generation is a new paid job. Check the previous charge first.",deleteHistory:"Remove record",noMatch:"This model is no longer available.",
  linkMissing:"Could not restore a reference image.",clear:"Clear",ready:"Ready",useImage:"Use for video",badInput:"Select an available group and model first."
};
for (const [lang,copy] of Object.entries({zh,en,ko:{...en,title:"창작 캔버스",back:"코드로 돌아가기",prompt:"프롬프트",image:"이미지",video:"동영상",audio:"오디오",music:"음악",generate:"생성",cancel:"취소",confirm:"확인 후 생성",paid:"유료 작업 제출",privacy:"프롬프트, 설정 및 참조 이미지가 전송됩니다. 최종 요금은 Vand 청구 내역을 확인하세요."}})){
  i18n.addResourceBundle(lang,"vandCanvas",copy,true,true);
}
