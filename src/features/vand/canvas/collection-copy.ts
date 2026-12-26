import i18n from "@/lib/i18n";

const en = {
  title: "Works & asset library", navigation: "Library sections", works: "Works", character: "Characters",
  scene: "Scenes", reference: "References", close: "Close library", search: "Search library", view: "Show items",
  active: "All", favorites: "Favorites", archived: "Archive", favorite: "Favorite", archive: "Archive item", restore: "Restore item",
  noResults: "No items match your search or filters.", noWorks: "Imported media and completed works from your canvases appear here.",
  noEntries: "Add text or media you want to reuse across canvases.", untitled: "Untitled canvas",
  newEntry: "Add to library", saveToLibrary: "Save to library", edit: "Edit entry", save: "Save entry", cancel: "Cancel editing",
  name: "Name", category: "Category", text: "Prompt text", media: "Media", noMedia: "No media",
  usePrompt: "Copy text from a canvas", choosePrompt: "Choose a prompt", requireContent: "Enter prompt text, choose media, or add both.",
  source: "Canvases", model: "Model", promptLabel: "{{board}} · {{text}}", assetName: "{{kind}} · {{id}}",
  image: "Image", video: "Video", audio: "Audio", music: "Music", showPreview: "Preview media", hidePreview: "Hide preview",
  loadingPreview: "Loading preview…", previewError: "This media file could not be opened.", reuse: "Reuse", chooseDestination: "Choose a destination",
  destination: "Insert into {{board}}", standalone: "Standalone nodes", newTarget: "Connect to new {{kind}} node",
  existingTarget: "Connect to {{kind}} #{{number}} · {{name}}", unnamedTarget: "Untitled node", insert: "Insert into canvas",
  standaloneMedia: "Video and audio can be added as standalone media nodes.",
  readError: "The local library could not be read.", saveError: "The local library could not be saved.",
  insertError: "The destination is no longer available. Choose another node.",
};

const zh: typeof en = {
  title: "作品与素材库", navigation: "素材库分类", works: "作品", character: "角色", scene: "场景", reference: "参考素材",
  close: "关闭素材库", search: "搜索作品或素材", view: "查看范围", active: "全部", favorites: "收藏", archived: "归档",
  favorite: "收藏", archive: "归档条目", restore: "恢复条目", noResults: "没有匹配的条目。",
  noWorks: "这里会显示各画布的导入媒体和已完成作品。", noEntries: "添加要跨画布复用的文字或媒体。", untitled: "未命名画布",
  newEntry: "添加素材", saveToLibrary: "存入素材库", edit: "编辑条目", save: "保存条目", cancel: "取消编辑", name: "名称",
  category: "分类", text: "提示词文字", media: "媒体", noMedia: "无媒体", usePrompt: "从画布复制提示词", choosePrompt: "选择提示词",
  requireContent: "请填写提示词或选择媒体，也可以同时添加两者。", source: "来源画布", model: "模型", promptLabel: "{{board}} · {{text}}",
  assetName: "{{kind}} · {{id}}", image: "图片", video: "视频", audio: "音频", music: "音乐", showPreview: "预览媒体",
  hidePreview: "收起预览", loadingPreview: "正在加载预览…", previewError: "无法打开此媒体文件。", reuse: "复用", chooseDestination: "选择目标节点",
  destination: "插入到「{{board}}」", standalone: "独立节点", newTarget: "连到新建的{{kind}}节点",
  existingTarget: "连到{{kind}}节点 {{number}} · {{name}}", unnamedTarget: "未命名节点", insert: "插入画布",
  standaloneMedia: "视频、音频可作为独立媒体节点插入。", readError: "无法读取本地素材库。", saveError: "无法保存本地素材库。",
  insertError: "目标节点已不可用，请选择其他节点。",
};

const ko: typeof en = {
  title: "작품 및 소재 라이브러리", navigation: "라이브러리 분류", works: "작품", character: "캐릭터", scene: "장면",
  reference: "참고 소재", close: "라이브러리 닫기", search: "작품 또는 소재 검색", view: "표시 범위", active: "전체",
  favorites: "즐겨찾기", archived: "보관함", favorite: "즐겨찾기", archive: "항목 보관", restore: "항목 복원",
  noResults: "조건에 맞는 항목이 없습니다.", noWorks: "각 캔버스에서 가져온 미디어와 완성한 작품이 여기에 표시됩니다.",
  noEntries: "캔버스에서 다시 사용할 텍스트나 미디어를 추가하세요.", untitled: "이름 없는 캔버스", newEntry: "소재 추가",
  saveToLibrary: "라이브러리에 저장", edit: "항목 편집", save: "항목 저장", cancel: "편집 취소", name: "이름", category: "분류",
  text: "프롬프트 텍스트", media: "미디어", noMedia: "미디어 없음", usePrompt: "캔버스에서 프롬프트 복사", choosePrompt: "프롬프트 선택",
  requireContent: "프롬프트를 입력하거나 미디어를 선택하세요. 둘 다 추가할 수도 있습니다.", source: "출처 캔버스", model: "모델",
  promptLabel: "{{board}} · {{text}}", assetName: "{{kind}} · {{id}}", image: "이미지", video: "동영상", audio: "오디오",
  music: "음악", showPreview: "미디어 미리보기", hidePreview: "미리보기 닫기", loadingPreview: "미리보기를 불러오는 중…",
  previewError: "이 미디어 파일을 열 수 없습니다.", reuse: "재사용", chooseDestination: "연결 대상 선택", destination: "‘{{board}}’에 삽입",
  standalone: "독립 노드", newTarget: "새 {{kind}} 노드에 연결", existingTarget: "{{kind}} 노드 {{number}}에 연결 · {{name}}",
  unnamedTarget: "이름 없는 노드", insert: "캔버스에 삽입", standaloneMedia: "동영상과 오디오는 독립 미디어 노드로 추가할 수 있습니다.",
  readError: "로컬 라이브러리를 읽을 수 없습니다.", saveError: "로컬 라이브러리를 저장할 수 없습니다.",
  insertError: "대상 노드를 사용할 수 없습니다. 다른 노드를 선택하세요.",
};

for (const [language, copy] of Object.entries({ en, zh, ko })) {
  i18n.addResourceBundle(language, "vandCollection", copy, true, true);
}
