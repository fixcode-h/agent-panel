/** 英文词典的一部分，键是中文原文 */
export const EN_SPEECH: Record<string, string> = {
  // 本机语音输入：输入框上的麦克风按钮
  '这个页面不能录音：浏览器只允许 localhost / 127.0.0.1 或 https 的页面使用麦克风':
    "This page can't record: browsers only allow the microphone on localhost / 127.0.0.1 or https pages",
  '没有麦克风权限：在浏览器地址栏左边的网站设置里允许使用麦克风后再试':
    'No microphone permission: allow the microphone in the site settings to the left of the address bar, then try again',
  没有找到麦克风: 'No microphone found',
  麦克风被别的程序占用了: 'The microphone is in use by another program',
  '录音失败：{error}': 'Recording failed: {error}',
  '没有听清说了什么，再说一遍试试': "Couldn't make out what was said. Try again",
  '语音识别失败：{error}': 'Speech recognition failed: {error}',
  '正在识别…': 'Recognizing…',
  '停止录音并识别（Esc 放弃）': 'Stop and transcribe (Esc to discard)',
  '语音输入：点一下开始说话，再点一下转成文字': 'Voice input: click to start talking, click again to transcribe',

  // 设置 → 语音输入
  语音输入: 'Voice input',
  启用语音输入: 'Enable voice input',
  '语音识别库没有这台电脑（{platform}）的版本，暂时用不了语音输入':
    "The speech recognition library has no build for this computer ({platform}), so voice input isn't available yet",
  '已下载，可以直接用': 'Downloaded and ready',
  '选一个下载，下载好后点「使用」切换。中文为主推荐 SenseVoice；电脑内存小选 Paraformer；英文和其它语言多选 Whisper。第一次下载还会带上识别库（约 30 MB）。':
    'Download one, then click "Use" to switch to it. SenseVoice is best for mostly Chinese; Paraformer for low-memory computers; Whisper for English and other languages. The first download also fetches the recognition library (about 30 MB).',
  使用中: 'In use',
  使用国内镜像下载语音模型: 'Download speech models from China mirrors',
  存放位置: 'Location',
  '删掉后要用需要重新下载。识别库保留，别的模型不受影响。':
    "You'll need to download it again to use it. The recognition library and other models are kept.",

  // 模型说明（shared/speech.ts）
  '中文、粤语、英文、日文、韩文都能识别，中英混说也认得准，自带标点。速度很快，普通 CPU 上几秒的话不到半秒出字':
    'Recognizes Mandarin, Cantonese, English, Japanese and Korean, handles mixed Chinese and English well, and adds punctuation. Very fast: a few seconds of speech transcribes in under half a second on an ordinary CPU',
  '和上面是同一个模型的完整精度版：准确率略高一点，体积是它的 4 倍左右、也慢一些':
    'Full-precision version of the model above: slightly more accurate, about 4× the size and somewhat slower',
  '阿里 FunASR 的中文小模型：只有 79MB，最省内存，普通话识别稳，也认得夹在中文里的英文单词；不带标点':
    "Alibaba FunASR's small Chinese model: only 79 MB and the lightest on memory, reliable for Mandarin and picks up English words mixed in; no punctuation",
  'OpenAI Whisper 的小号模型：支持近百种语言，英文为主时选它；中文偶尔会写成繁体':
    "OpenAI Whisper's small model: nearly 100 languages, a good pick for mostly English; Chinese sometimes comes out in Traditional characters",
  'Whisper 里准确率最高的一档之一，多语言效果好；体积大，没有显卡时一句话要几秒':
    'One of the most accurate Whisper models, strong across languages; large, and takes a few seconds per sentence without a GPU',

  // 服务端（server/speech/speech.ts）
  '下载识别库 {name}': 'Downloading recognition library {name}',
  '解压识别库失败：{error}': 'Failed to extract the recognition library: {error}',
  没有这个语音模型: 'No such speech model',
  '语音识别库没有这台电脑（{platform}）的版本':
    'The speech recognition library has no build for this computer ({platform})',
  '还有下载在进行：{step}': 'Another download is in progress: {step}',
  准备下载: 'Preparing download',
  '这个模型正在下载，先取消再删除': 'This model is downloading. Cancel it before deleting',
  '加载语音识别库失败：{error}': 'Failed to load the speech recognition library: {error}',
  '语音输入没有打开，请到设置 → 语音输入里打开': 'Voice input is off. Turn it on in Settings → Voice input',
  '还没有下载 {name}，请到设置 → 语音输入里下载': "{name} isn't downloaded yet. Download it in Settings → Voice input",
  没有收到录音: 'No recording received',
  '录音太长了，一次最多两分钟': 'The recording is too long; two minutes at most',
  // 语音朗读：回复下面的朗读按钮、设置 → 语音朗读、服务端的朗读接口
  停止朗读: 'Stop reading',
  朗读: 'Read aloud',
  朗读总结: 'Read the summary aloud',
  '朗读失败：{error}': 'Read aloud failed: {error}',
  '回复下面的朗读按钮念没折叠的总结。本机模型在这台电脑上生成语音，文字不上传。':
    'The read-aloud button under a reply reads the summary that is not folded away. The local model generates speech on this computer; text is never uploaded.',
  语音朗读: 'Read aloud',
  朗读引擎: 'Engine',
  '开源的 Kokoro 模型，在本机生成语音': 'Open-source Kokoro model, generating speech on this computer',
  '还没下载模型，在下面的列表里下载': 'No model downloaded yet; download one from the list below',
  '浏览器自带的语音，不用下载；音质看系统，Edge 里的「自然」语音最好':
    "The browser's built-in voices, nothing to download. Quality depends on the system; Edge's “Natural” voices sound best",
  浏览器语音: 'Browser voice',
  本机模型: 'Local model',
  音色: 'Voice',
  'Kokoro 中文版的音色，名字是模型里的编号；挑一个试听看看':
    'Voices of the Kokoro Chinese model, named by their IDs in the model; try a few with Preview',
  朗读音色: 'Read-aloud voice',
  语音: 'Voice',
  系统和浏览器装了哪些语音就列哪些: 'Lists whatever voices the system and browser have installed',
  '自动（优先「自然」语音）': 'Auto (prefers “Natural” voices)',
  语速: 'Speed',
  '1 倍是正常语速': '1× is normal speed',
  朗读语速: 'Read-aloud speed',
  试听: 'Preview',
  用上面的设置念一句示例: 'Reads a sample sentence with the settings above',
  '开源的 Kokoro 中文版，中英混读。下载好后自动换成本机模型。第一次下载还会带上识别库（约 30 MB，和语音输入共用，已经下过就不再下）。':
    'Open-source Kokoro Chinese model that reads mixed Chinese and English. Switches to the local model once downloaded. The first download also fetches the speech runtime (about 30 MB, shared with voice input; skipped if already there).',
  '语音识别库没有这台电脑（{platform}）的版本，只能用浏览器语音':
    'The speech runtime has no build for this computer ({platform}); only browser voices are available',
  '删掉后要用需要重新下载。识别库保留，语音输入不受影响。':
    "You'll need to download it again to use it. The speech runtime stays; voice input is not affected.",
  '在线演示没有本机朗读模型，请在设置 → 语音朗读里改用浏览器语音':
    'The online demo has no local read-aloud model; switch to browser voice in Settings → Read aloud',
  '开源的 Kokoro 中文版：中英混读，55 个中文女声、45 个中文男声；体积小、普通 CPU 上也念得动':
    'Open-source Kokoro Chinese model: reads mixed Chinese and English, with 55 female and 45 male Chinese voices. Small enough to run on an ordinary CPU',
  '和上面是同一个模型的完整精度版：音质略好一点，体积大一倍多、也慢一些':
    'Full-precision version of the model above: slightly better audio, more than twice the size and slower',
  中文女声: 'Chinese female',
  中文男声: 'Chinese male',
  英文: 'English',
  没有这个朗读模型: 'No such read-aloud model',
  '解压 {name}': 'Extracting {name}',
  '解压朗读模型失败：{error}': 'Failed to extract the read-aloud model: {error}',
  '模型包里缺文件，解压后没有 {file}': 'The model archive is missing files: no {file} after extracting',
  '还没有下载 {name}，请到设置 → 语音朗读里下载': '{name} is not downloaded yet; download it in Settings → Read aloud',
  没有要朗读的文字: 'Nothing to read',
  '一次最多朗读 {n} 个字': 'At most {n} characters per request',
}
