window.__ModuleLoader__.load({
  id: 'dsh-plugin-photograph',
  factory(require) {
    const React = require('react');
    const { createElement, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React;
    // Use the host's public React controls, never a second copy of React.
    // Older DSH releases may omit a primitive or not forward refs yet.
    let primitives = {};
    try { primitives = require('@deepseek-ai/dsh-client-ui-primitives') || {}; }
    catch { /* Keep the standalone client and older hosts usable. */ }
    const photoSurface = /\b(?:phg-thumb|ps-frame|pr-print|po-frame|ph-film-button|ph-project|pw-task|pw-folder|pf-demo|pv-film-frame|pe-film-shot|pe-sync-shot)\b/;
    function h(type, props, ...children) {
      if (type === 'button' && primitives.Button && !photoSurface.test(props?.className) &&
          (!props?.ref || primitives.Button.render)) {
        const names = props?.className || '';
        const variant = names.includes('phg-primary') ? 'primary' :
          /\b(?:ps-link|phg-quiet|pf-close|phg-date)\b/.test(names) ? 'ghost' : 'outline';
        return createElement(primitives.Button, { variant, size: variant === 'ghost' ? 'sm' : 'md',
          'data-ph-control': variant, ...props }, ...children);
      }
      if (type === 'input' && primitives.Input && (!props.type || props.type === 'text' || props.type === 'search') &&
          (!props.ref || primitives.Input.render)) {
        return createElement(primitives.Input, { ...props, className: 'phg-input ' + (props.className || '') });
      }
      return createElement(type, props, ...children);
    }
    function toggleControl(label, checked, onChange, disabled, className) {
      if (primitives.Switch) return h('label', { className: 'phg-toggle ' + (className || '') },
        h(primitives.Switch, { label, checked, disabled, onChange }), h('span', null, label));
      return h('label', { className }, h('input', { type: 'checkbox', checked, disabled,
        onChange: event => onChange(event.target.checked) }), label);
    }
    const ID = 'dsh-plugin-photograph';
    /* PHOTOGRAPH_ASSET_MODEL */
    /* PHOTOGRAPH_PHOTO_INDEX */
    /* PHOTOGRAPH_PREVIEW_QUEUE */
    /* PHOTOGRAPH_ADJUSTMENTS */
    /* PHOTOGRAPH_LIVE_PREVIEW */
    /* PHOTOGRAPH_TASKS */
    /* PHOTOGRAPH_BRIEF */
    /* PHOTOGRAPH_INTENT */
    /* PHOTOGRAPH_MANIFEST */
    /* PHOTOGRAPH_DELIVERY */
    /* PHOTOGRAPH_ZIP */
    /* PHOTOGRAPH_GROUPING */
    const sampleAtlas = /* PHOTOGRAPH_ATLAS_URI */;
    const css = /* PHOTOGRAPH_WORKFLOW_CSS */.replace('/* PHOTOGRAPH_SAMPLE_ATLAS */', sampleAtlas);
    const language = {
      zh: {
        localeCode: 'zh', title: '照片工作台', choose: '选择目录', demo: '示例图库', back: '返回当前目录', readOnly: '只读目录',
        folderOptions: '最近目录或粘贴路径', folderTitle: '打开照片目录', editPath: '编辑路径', reselect: '重新选择',
        folderHint: '支持本机或外接硬盘的完整路径。只填目录名时从 D:\\Pictures 下查找。', path: '目录名或完整路径', browse: '浏览…',
        recentFolders: '最近打开', forgetFolders: '清除记录', useCache: '缓存索引、缩略图和 AI 描述', clearCache: '清空缓存', cacheUnavailable: '磁盘缓存不可用', cacheCleared: '已清空', currentFolder: '当前目录', selectAgain: '重新扫描',
        scope: '只读当前目录，不含子目录。同名 RAW 和 JPEG 合为一张，分批载入全部照片。', permit: '允许 DSH 助手查询照片索引、查看缩略图。最近 5 个目录路径保存在本机。',
        folderHintMac: '粘贴 Finder 复制的路径，或填写「图片」目录下的文件夹名称。外接硬盘路径以 /Volumes/ 开头。',
        invalidPath: '请选择本地文件夹，不能直接打开根目录。', folderNameError: '请检查目录名，不支持相对跳转或特殊字符。',
        pickerFallback: '系统选择器不可用，请输入或粘贴路径。', scan: '授权并打开', cancel: '取消',
        folderBusy: '上次扫描还未结束，请稍后重试。',
        picking: '选择中…', indexing: '正在读取照片…', missingFolder: '找不到这个目录，请检查路径，或确认硬盘已连接。',
        lockedFolder: '无法读取该目录，请检查访问权限。', linkedFolder: '不支持快捷方式或目录联接，请直接选择照片所在目录。',
        emptyFolder: '这一层没有可打开的照片。若照片放在子目录里，请直接选择那个子目录。',
        intent: '筛选照片', placeholder: '搜索文件名、拍摄日期，或输入「仅 RAW」',
        run: '本地筛选', all: '全部照片', date: '按拍摄日期分组', camera: '按相机分组', pair: '按文件配对分组',
        tab_all: '全部', tab_date: '拍摄日期', tab_camera: '相机', tab_pair: '文件配对',
        collapseAll: '全部收起', expandAll: '全部展开', collapseDate: '收起', expandDate: '展开', clearFilters: '清除筛选',
        foldHint: '收起只改变显示，不改变已选照片或 AI 分析范围。', selectDay: '只选这天', selectGroup: '只选这组',
        selectedInGroup: '已选 {n} 张', jpegCount: '仅 JPEG {n} 张',
        pendingTitle: '待确认建议', reviewHint: '以前的 AI 建议可以转为选片任务。确认建议只记录决定，不改变照片标记。',
        continueReview: '转为选片任务', openTask: '打开选片任务', createdTask: '已保存为选片任务',
        filters: '筛选条件', filename: '文件名', mark: '选片标记',
        any: '不限', dateFrom: '拍摄日期起', dateTo: '拍摄日期止', invalidDates: '结束日期应在起始日期之后。',
        intentHint: '本地筛选支持文件名、按日期或相机分组、查找仅 JPEG 或仅 RAW。创作要求请回到目录概览填写。',
        agent: 'AI 选片', analyzing: 'AI 正在分析…', analysis: 'AI 分析', analyzeDefault: '请概括这批照片的拍摄时间、设备和文件配对情况。',
        analysisFailed: 'AI 分析失败', stopped: '分析已取消',
        'jpeg-only': '仅 JPEG', 'raw-only': '仅 RAW', paired: 'RAW + JPEG', ambiguous: '配对待确认', related: '旁车或衍生文件',
        unknownDate: '拍摄日期未知', unknownCamera: '相机未知', missing: '无可用 EXIF', unreadable: 'JPEG 元数据读取失败',
        'no-jpeg': '此资产没有 JPEG 元数据来源', shots: '张', files: '个文件', cameras: '台相机', days: '个拍摄日期',
        sampleLimit: '旧版后端只载入部分文件，请完全退出并重新打开 DSH。', noResults: '没有符合条件的照片。',
        preview: '查看照片', compare: '对比两张', clear: '取消选择', selected: '张已选',
        previous: '上一张', next: '下一张', closePhoto: '关闭大图', close: '关闭',
        embedded: '内嵌 JPEG',
        decode: '解码 RAW', decoded: 'RAW 已解码', decodeHint: '在本机解码这一张 RAW，可能需要几秒和较多内存。切图会取消。',
        rawBusy: '上一张 RAW 仍在处理中，请稍后再试。',
        decoding: '本地解码中…', cancelDecode: '取消解码', backPreview: '返回预览', noEmbedded: '没有可用的内嵌预览',
        restartHost: '照片插件的后台还在使用旧版本。请在 DSH 左上角选择「应用 → 退出」，重新打开 DSH 后再选择照片目录。只刷新页面或关闭窗口不会更新后台。',
        zoomIn: '放大', zoomOut: '缩小', sync: '同步缩放', unsupported: '无 JPEG 预览',
        fit: '适应', fitHint: '适应窗口', info: '照片信息', strip: '相邻照片',
        zoomHint: '双击放大或还原，放大后拖动查看', backGrid: '返回', detailHint: '完整解码较慢，占用更多内存，色彩可能与相机预览不同。切图时会自动取消。',
        loading: '正在加载…', unavailable: '预览不可用', retry: '重试', associated: '关联文件',
        capturedAt: '拍摄时间', device: '相机', lens: '镜头', settings: '拍摄参数', dimensions: 'JPEG 尺寸',
        metadataSource: 'EXIF 来源', zone: '未记录时区', nearby: '文件名提示的关联', pending: '待确认',
        keep: '保留', candidate: '候选', reject: '不选', unmarked: '清除标记', undo: '撤销标记',
        saved: '标记已保存', localSaved: '示例标记已更新', review: '建议记录',
        refresh: '刷新建议', stage: '检查缺少 RAW 的照片', reason: '在已载入样本中没有同名 RAW。',
        reviewNone: '这里保留以前的建议和文件配对检查。新的 AI 选片会直接保存到左侧任务。', agentSource: 'AI 建议', ruleSource: '文件配对核查',
        pendingReview: '待确认', accepted: '已确认', dismissed: '已略过', accept: '确认这组建议', dismiss: '略过',
        reviewed: '已确认建议，照片标记未改变。', actionFailed: '操作失败',
      },
      en: {
        localeCode: 'en', title: 'Photo studio', choose: 'Choose folder', demo: 'Sample collection', back: 'Back to folder', readOnly: 'Read-only folder',
        folderOptions: 'Recent folders or paste a path', folderTitle: 'Open a photo folder', editPath: 'Edit path', reselect: 'Choose another',
        folderHint: 'Paste a local path. Short names are resolved under D:\\Pictures.', path: 'Folder name or full path', browse: 'Browse…',
        recentFolders: 'Recently opened', forgetFolders: 'Clear history', useCache: 'Cache index, thumbnails and AI notes locally', clearCache: 'Clear cache', cacheUnavailable: 'Disk cache unavailable', cacheCleared: 'Cleared', currentFolder: 'Current folder', selectAgain: 'Rescan folder',
        scope: 'Read only this folder, pair matching RAW and JPEG files, and load all photos in batches.', permit: 'Allow the DSH assistant to query the index and request thumbnails. The last five paths are saved locally.',
        folderHintMac: 'Paste a Finder path or a folder name under Pictures. External drives use /Volumes/.',
        invalidPath: 'Choose a local folder below the root.', folderNameError: 'Check the folder name for invalid characters or relative path segments.',
        pickerFallback: 'The system picker is unavailable. Enter or paste a path.', scan: 'Allow and open', cancel: 'Cancel',
        folderBusy: 'A scan is still finishing. Please try again in a moment.',
        picking: 'Choosing…', indexing: 'Reading photos…', missingFolder: 'Folder not found. Check the path or reconnect the drive.',
        lockedFolder: 'Cannot read this folder. Check access permissions.', linkedFolder: 'Select the actual photo folder instead of a link or junction.',
        emptyFolder: 'No supported photos at this level. Select the subfolder containing your photos.',
        intent: 'Filter photos', placeholder: 'Search by filename, capture date or RAW only',
        run: 'Filter locally', all: 'All photos', date: 'By capture date', camera: 'By camera', pair: 'By file pairing',
        tab_all: 'All', tab_date: 'Capture date', tab_camera: 'Camera', tab_pair: 'File pairing',
        collapseAll: 'Collapse all', expandAll: 'Expand all', collapseDate: 'Collapse', expandDate: 'Expand', clearFilters: 'Clear filters',
        foldHint: 'Collapsing changes visibility only. It keeps the selection and AI scope.', selectDay: 'Select only this date', selectGroup: 'Select only this group',
        selectedInGroup: '{n} selected', jpegCount: '{n} JPEG only',
        pendingTitle: 'Pending suggestions', reviewHint: 'Earlier suggestions can become selection tasks. Confirming records your decision without changing marks.',
        continueReview: 'Create selection task', openTask: 'Open selection task', createdTask: 'Saved as a selection task',
        filters: 'Filters', filename: 'Filename', mark: 'Selection mark',
        any: 'Any', dateFrom: 'Capture date from', dateTo: 'Capture date through', invalidDates: 'Choose an end date after the start date.',
        intentHint: 'Filter locally by filename, date, camera or file pairing. Enter creative requests on the project home.',
        agent: 'Select with AI', analyzing: 'AI is analyzing…', analysis: 'AI analysis', analyzeDefault: 'Summarize the capture times, equipment and file pairing in these photos.',
        analysisFailed: 'AI analysis failed', stopped: 'Analysis cancelled',
        'jpeg-only': 'JPEG only', 'raw-only': 'RAW only', paired: 'RAW + JPEG', ambiguous: 'Ambiguous pairing', related: 'Sidecar or derivative',
        unknownDate: 'Unknown capture date', unknownCamera: 'Unknown camera', missing: 'No usable EXIF', unreadable: 'Unreadable JPEG metadata',
        'no-jpeg': 'No JPEG metadata source', shots: 'photos', files: 'files', cameras: 'cameras', days: 'capture dates',
        sampleLimit: 'An older backend loaded only part of the folder. Quit and reopen DSH.', noResults: 'No matching photos.',
        preview: 'View photo', compare: 'Compare two', clear: 'Clear selection', selected: 'selected',
        previous: 'Previous photo', next: 'Next photo', closePhoto: 'Close preview', close: 'Close',
        embedded: 'Embedded JPEG',
        decode: 'Decode RAW', decoded: 'RAW rendered', decodeHint: 'Decodes one file locally. This can use significant memory. Changing photos cancels the operation.',
        rawBusy: 'Another RAW file is still being processed. Try again in a moment.',
        decoding: 'Decoding locally…', cancelDecode: 'Cancel decoding', backPreview: 'Back to preview', noEmbedded: 'No embedded preview available',
        restartHost: 'The photo plugin backend is out of date. Choose App → Quit in DSH, reopen DSH and select your folder again. Refreshing or closing the window will not update the backend.',
        zoomIn: 'Zoom in', zoomOut: 'Zoom out', sync: 'Sync zoom', unsupported: 'No JPEG preview',
        fit: 'Fit', fitHint: 'Fit to window', info: 'Photo info', strip: 'Nearby photos',
        zoomHint: 'Double-click to zoom or reset. Drag to pan when zoomed.', backGrid: 'Back', detailHint: 'Full rendering takes longer and uses more memory. Colors may differ from the camera preview. Changing photos cancels it.',
        loading: 'Loading…', unavailable: 'Preview unavailable', retry: 'Retry', associated: 'Associated files',
        capturedAt: 'Captured', device: 'Camera', lens: 'Lens', settings: 'Exposure', dimensions: 'JPEG dimensions',
        metadataSource: 'EXIF source', zone: 'Timezone unavailable', nearby: 'Potential filename associations', pending: 'Pending',
        keep: 'Keep', candidate: 'Candidate', reject: 'Reject', unmarked: 'Clear mark', undo: 'Undo mark',
        saved: 'Marks saved', localSaved: 'Sample marks updated', review: 'Suggestions',
        refresh: 'Refresh suggestions', stage: 'Check for missing RAWs', reason: 'The loaded sample contains no matching RAW.',
        reviewNone: 'Previous suggestions and pairing checks appear here. New AI picks are saved as tasks.', agentSource: 'AI suggestion', ruleSource: 'File pairing check',
        pendingReview: 'Pending', accepted: 'Confirmed', dismissed: 'Dismissed', accept: 'Confirm suggestions', dismiss: 'Dismiss',
        reviewed: 'Suggestions confirmed. No marks changed.', actionFailed: 'Action failed',
      },
    };

    /* PHOTOGRAPH_SAMPLE */

    function routeIntent(value) {
      const intent = value.trim().toLowerCase();
      if (!intent) return null;
      const groupBy = /(?:按|by\s*).{0,6}(?:相机|设备|camera)/.test(intent) ? 'camera'
        : /(?:按|by\s*).{0,8}(?:拍摄日|日期|时间|date)|按天/.test(intent) ? 'date'
          : /(?:按|by\s*).{0,6}(?:配对|格式|pair)/.test(intent) ? 'pair' : null;
      const pair = /仅\s*jpeg|只有\s*jpeg|jpeg.only|无.{0,5}raw|没.{0,7}raw|without raw/.test(intent) ? 'jpeg-only'
        : /仅\s*raw|只有\s*raw|raw.only/.test(intent) ? 'raw-only' : null;
      return groupBy || pair ? { groupBy: groupBy ?? 'all', pair: pair ?? '' } : null;
    }

    function trapKeys(event, root, close) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key !== 'Tab' || !root) return;
      const nodes = [...root.querySelectorAll('button:not(:disabled),input:not(:disabled),summary,[tabindex="0"]')];
      const first = nodes[0], last = nodes.at(-1);
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === root)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === root)) {
        event.preventDefault(); first.focus();
      }
    }

    function Icon({ size = 20 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true },
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 4 }),
        h('circle', { cx: 16, cy: 9, r: 2 }), h('path', { d: 'm3 17 6-6 6 7 3-3 3 3' }));
    }
    const button = (label, action, props = {}) => h('button', { type: 'button', onClick: action, ...props }, label);
    const row = (className, ...children) => h('div', { className: `phg-row ${className}` }, ...children);

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(ID, language));
        const t = ctx.locale.bind(ID);
        let openedDirectory = null;
        let sampleData = sample;
        const rpcLifetime = new AbortController();
        const previewPrefix = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
        let previewSerial = 0;
        ctx.effect(() => () => rpcLifetime.abort());
        function batchNotice(count) {
          const batches = Math.ceil(count / AI_BATCH_SIZE);
          return t('localeCode') === 'zh'
            ? `AI 将分 ${batches} 批查看，再汇总结果。会多次调用模型，可先按日期或选中照片缩小范围。`
            : `AI will review ${batches} batches, then compare results. This uses multiple model calls. Filter or select photos to narrow the scope.`;
        }
        function batchStatus({ stage, batch, batches }, withImages) {
          const zh = t('localeCode') === 'zh';
          if (stage === 'index') return zh ? '正在等待本地分析完成…' : 'Waiting for local indexing…';
          if (stage === 'intent') return zh ? 'AI 正在拆解创作要求，仅发送文字…' : 'Planning the search with text only…';
          if (stage === 'semantic') return zh ? '正在本机按画面寻找候选…' : 'Finding matching scenes locally…';
          if (stage === 'local') return (zh ? '本地归组' : 'Grouping locally') + ' · ' + batch + ' / ' + batches;
          if (stage === 'focus') return zh ? 'AI 正在挑选值得展开的组…' : 'Selecting priority groups…';
          if (stage === 'detail') return zh ? '正在用大缩略图复核入围照片…' : 'Reviewing larger previews…';
          if (stage === 'final') return zh ? '正在汇总各批结果…' : 'Comparing batches…';
          if (stage === 'describe') return (zh ? '正在生成画面描述' : 'Describing images') + ' · ' + batch + ' / ' + batches;
          if (stage === 'choose') return zh ? '正在根据画面描述选片…' : 'Choosing from visual descriptions…';
          const initial = withImages ? (zh ? '正在查看照片' : 'Reviewing photos') : (zh ? '正在分析索引' : 'Reviewing index');
          const step = stage === 'initial' ? initial : (zh ? '正在复选' : 'Comparing candidates');
          return zh ? `${step} · 第 ${batch} / ${batches} 批` : `${step} · ${batch} / ${batches}`;
        }
        async function callHost(payload, signal, onProgress) {
          const connection = ctx.get('connection');
          if (!connection?.rpc?.call) throw new Error('Reconnect DeepSeek Harness.');
          const active = signal ? AbortSignal.any([signal, rpcLifetime.signal]) : rpcLifetime.signal;
          const previewId = payload.method === 'photoEditImage' && !payload.exportCopy &&
            !payload.cameraReference && usesArt(payload.engine) ? previewPrefix + '-' + (++previewSerial) : null;
          function stopPreview() {
            if (rpcLifetime.signal.aborted) return;
            void callHost({ method: 'cancelEditPreview', previewId, scanId: payload.scanId, assetId: payload.assetId })
              .catch(() => {}); // Older hosts still have the ordinary request signal.
          }
          let finished = false, timer, previous;
          async function poll() {
            if (finished || active.aborted) return;
            try {
              const { progress } = await callHost({ method: 'aiProgress', scanId: payload.scanId, taskId: payload.taskId }, active);
              if (finished || active.aborted) return;
              const message = progress && batchStatus(progress, payload.withImages && !payload.visualPlan);
              if (message && message !== previous) {
                previous = message;
                onProgress(message);
              }
            } catch { /* Only the main request determines success. */ }
            if (!finished && !active.aborted) timer = setTimeout(poll, 1500);
          }
          if (onProgress && payload.scanId !== 'sample') timer = setTimeout(poll, 700);
          try {
            active.throwIfAborted();
            if (previewId) active.addEventListener('abort', stopPreview, { once: true });
            const reply = await connection.rpc.call('/photograph', 'photograph.dispatch',
              previewId ? { ...payload, previewId } : payload, active);
            if (!reply?.ok) throw Object.assign(new Error(reply?.error?.message ?? 'Photo request failed.'), { code: reply?.error?.code });
            return reply.value;
          } catch (error) {
            if (error.code === 'UNKNOWN_METHOD' || error.message === 'Unknown Photograph operation.' ||
                error.message === 'transport failure for /photograph/photograph.dispatch: HTTP 404') {
              throw Object.assign(new Error(t('restartHost')), { code: 'OUTDATED_HOST' });
            }
            throw error;
          } finally {
            finished = true;
            if (previewId) active.removeEventListener('abort', stopPreview);
            if (timer != null) clearTimeout(timer);
          }
        }
        /* PHOTOGRAPH_GROUP_UI */
        /* PHOTOGRAPH_SEMANTIC */
        /* PHOTOGRAPH_ASSISTANT */
        /* PHOTOGRAPH_HOME */
        /* PHOTOGRAPH_EDIT_PLAN */
        /* PHOTOGRAPH_SEQUENCE */
        /* PHOTOGRAPH_RETOUCH */
        /* PHOTOGRAPH_OUTPUT_UI */
        /* PHOTOGRAPH_STUDIO */
        /* PHOTOGRAPH_FOLDER_PICKER */
        /* PHOTOGRAPH_PHOTO_ACTIONS */
        /* PHOTOGRAPH_VIEWER */
        function SourceWorkbench() {
          useSyncExternalStore(fn => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot());
          const theme = ctx.get('theme');
          const tone = useSyncExternalStore(
            fn => theme && ctx.on ? ctx.on('theme/change', fn) : () => {},
            () => theme?.getTheme?.()?.active?.colorScheme ?? 'light',
          );
          const [data, setData] = useState(() => openedDirectory);
          // Follow DSH until the user chooses a different viewing background.
          const [deskOverride, setDesk] = useState(null);
          const desk = deskOverride ?? (tone === 'dark' ? 'dark' : 'light');
          const [viewer, setViewer] = useState(false);
          const [settings, setSettings] = useState(null);
          const [overviewError, setOverviewError] = useState('');
          const revision = useRef(0);
          async function update(update, signal) {
            const ticket = ++revision.current;
            let value;
            try {
              value = await callHost({ method: 'librarySettings', update, overview: !update }, signal);
            } catch (error) {
              if (!signal?.aborted && ticket === revision.current) setOverviewError(error.message);
              throw error;
            }
            if (signal?.aborted || ticket !== revision.current) return;
            setOverviewError('');
            recentPhotoFolders = value.recent;
            setSettings(value);
            return value;
          }
          const folders = useFolderPicker(setData, !data, settings, update, tone);
          const semantic = useSemantic(settings, data?.scanId === 'sample' ? undefined : data?.scanId);
          useEffect(() => {
            const controller = new AbortController();
            void update(undefined, controller.signal).catch(() => {});
            const scanId = openedDirectory?.scanId;
            if (scanId) {
              callHost({ method: 'status' }, controller.signal).then(status => {
                if (!controller.signal.aborted && openedDirectory?.scanId === scanId && status.scanId !== scanId) {
                  openedDirectory = null;
                  setViewer(false);
                  setData(null);
                }
              }).catch(() => {});
            }
            return () => controller.abort();
          }, []);
          const demo = data?.scanId === 'sample';
          const openSample = () => setData(sampleData);
          function dashboard() {
            setData(null);
            setViewer(false);
            void update().catch(() => {});
          }
          const back = openedDirectory ? t('back') : (t('localeCode') === 'zh' ? '返回开始页' : 'Back to start');
          function saveSnapshot(patch) {
            if (demo) sampleData = { ...sampleData, ...patch };
            else if (openedDirectory?.scanId === data.scanId) openedDirectory = { ...openedDirectory, ...patch };
          }
          if (folders.loaded) return h('section', { className: 'phg', 'data-tone': tone },
            h('style', null, css),
            h(LoadingGallery, { key: folders.loaded.stream.scanId, ...folders.loaded, desk, exit: folders.exitPreview }));
          return h('section', { className: 'phg', 'data-tone': tone },
            h('style', null, css),
            h('div', { className: 'phg-shell', inert: folders.dialog || semantic.dialog ? '' : undefined },
              h('header', { className: 'phg-row phg-between phg-bar', inert: viewer ? '' : undefined },
                row('', h(Icon, { size: 18 }), h('strong', { className: 'phg-brand' }, t('title')),
                  data && h('span', { className: 'phg-scope phg-muted', title: data.path },
                    demo ? t('demo') : t('readOnly')), semantic.trigger),
                data && row('', (!demo || openedDirectory) && button(t('localeCode') === 'zh' ? '工作台首页' : 'Studio home', dashboard, { className: 'ps-link pw-home' }),
                  button(demo ? back : t('demo'), demo ? (openedDirectory ? () => setData(openedDirectory) : dashboard) : openSample, { className: 'phg-quiet' }),
                  folders.trigger)),
              data ? h(RealWorkbench, { key: data.scanId, data, settings, update, semantic, desk, setDesk, onSaved: saveSnapshot, onModalChange: setViewer })
                : folderStart(folders, openSample, settings, update, overviewError)),
            folders.dialog, semantic.dialog);
        }

        // One record per photo, shared by the grid, sidebar and filmstrip. Only mounted
        // views near the viewport pin an image. Keep a small LRU of compressed data URLs.
        function thumbnailRecords(index) {
          const records = new Map(), recent = new Map();
          let chars = 0;
          function take(id) {
            const src = recent.get(id);
            if (recent.delete(id)) chars -= src.length;
            return src;
          }
          function remember(id, src) {
            if (!src) return;
            take(id);
            recent.set(id, src);
            chars += src.length;
            while (recent.size > 96 || chars > 8 * 1024 * 1024) take(recent.keys().next().value);
          }
          records.append = rows => {
            for (const { assetId: id, hasPreview } of rows) {
              if (!hasPreview) continue;
              const listeners = new Set();
              let views = 0, image, revision = 0;
              function publish(value) {
                if (value === image) return;
                image = value;
                revision++;
                for (const render of listeners) render();
              }
              function retain() { if (++views === 1) publish(take(id)); }
              function release() {
                if (--views) return;
                remember(id, image);
                publish(undefined);
              }
              function subscribe(render) {
                listeners.add(render);
                return () => listeners.delete(render);
              }
              records.set(id, {
                retain, release, subscribe,
                // The filmstrip is outside the scrolling library. Its own timer requests
                // missing thumbnails only after fast paging stops.
                subscribeStrip(render) {
                  retain();
                  const remove = subscribe(render);
                  return () => { remove(); release(); };
                },
                get image() { return image; },
                get needed() { return views > 0 && !image; },
                snapshot: () => revision,
                store(src) { if (views) publish(src); else remember(id, src); },
              });
            }
          };
          records.append(index);
          return records;
        }

        function Thumbnail({ record, strip }) {
          // A completed read updates this photo's views, not the whole album. React
          // stores a small revision number instead of retaining old base64 strings.
          useSyncExternalStore(strip ? record.subscribeStrip : record.subscribe, record.snapshot);
          return record.image ? h('img', { src: record.image, alt: '', decoding: 'async' })
            : h('span', { className: 'phg-thumb-placeholder' }, t(record.image === null ? 'unavailable' : 'loading'));
        }

        function usePhotoImages(data) {
          const demo = data.scanId === 'sample';
          const [thumbnails] = useState(() => data.thumbnails ?? thumbnailRecords(data.index));
          const mounted = useRef(null), queue = useRef(null);
          if (!mounted.current) mounted.current = new AbortController();
          if (!queue.current) queue.current = createPreviewQueue(2);
          useEffect(() => {
            if (mounted.current.signal.aborted) { mounted.current = new AbortController(); queue.current = createPreviewQueue(2); }
            return () => { mounted.current.abort(); queue.current.close(); };
          }, []);
          async function readImage(id, size, signal) {
            const result = await callHost({ method: 'preview', scanId: data.scanId, assetId: id, size }, signal);
            if (result.size !== size || result.mime !== 'image/jpeg' || !/^data:image\/jpeg;base64,/.test(result.dataUrl)) throw new Error('Invalid JPEG preview.');
            return result.dataUrl;
          }
          async function loadThumbnail(id, priority = false) {
            const record = thumbnails.get(id);
            if (demo || !record?.needed) return;
            const signal = mounted.current.signal;
            try {
              await queue.current.run(id, async () => {
                // The user may have scrolled past this card while both readers were busy.
                if (signal.aborted || !record.needed) return;
                const image = await readImage(id, 'thumbnail', signal);
                if (!signal.aborted) record.store(image);
              }, priority);
            } catch { if (!signal.aborted) record.store(null); }
          }
          function sampleFrame(item) {
            return h('span', { className: 'phg-sample', 'aria-hidden': true,
              style: { backgroundPosition: `${(item.position % 3) * 50}% ${item.position < 3 ? 0 : 100}%` } });
          }
          function thumbnailView(item, strip = false) {
            if (demo) return sampleFrame(item);
            const record = thumbnails.get(item.assetId);
            return record ? h(Thumbnail, { record, strip })
              : h('span', { className: 'phg-thumb-placeholder' }, t(missingLabel(item)));
          }

          function retainCard(id, priority = false) {
            const record = thumbnails.get(id);
            if (!record) return;
            record.retain();
            void loadThumbnail(id, priority);
            return record.release;
          }
          return { thumbnails, mounted, readImage, loadThumbnail, retainCard, thumbnailView };
        }

        /* PHOTOGRAPH_GALLERY_ROWS */
        /* PHOTOGRAPH_GALLERY */
        function GallerySections({ draw, filters, collapsed, selected, marks, tasks, language, total, byId, renderCard, retain }) {
          // Keep the existing cards when typing a request, reading a reply or paging in the viewer.
          return useMemo(() => canWindowGallery(total)
            ? h(WindowedGallery, { draw, byId, renderCard, retain })
            : draw(ids => h('div', { className: 'phg-grid' }, ids.map(id => renderCard(id)))),
          [filters, collapsed, selected, marks, tasks, language, byId, total]);
        }

        function RealWorkbench({ data, settings, update, semantic = {}, onSaved, onModalChange, desk, setDesk }) {
          const demo = data.scanId === 'sample';
          const assistant = usePhotoAssistant(settings, update, data, semantic);
          const [direct, setDirect] = useState(false);
          const [rangeOpen, setRangeOpen] = useState(false);
          const [reviewChoice, setReviewChoice] = useState('quick');
          const [intent, setIntent] = useState(''), [filters, setFilters] = useState({ groupBy: 'date' });
          const [showFilters, setShowFilters] = useState(false), [showReviews, setShowReviews] = useState(false);
          const [collapsedDates, setCollapsedDates] = useState(() => new Set());
          const [marks, setMarks] = useState(data.marks), [history, setHistory] = useState([]);
          const [reviews, setReviews] = useState(data.reviews), [selected, setSelected] = useState([]);
          const { thumbnails, mounted, readImage, loadThumbnail, retainCard, thumbnailView } = usePhotoImages(data);
          const [status, setStatus] = useState(data.historyUnavailable ? (t('localeCode') === 'zh' ? '最近目录保存失败' : 'Could not save folder history') : ''), [saving, setSaving] = useState(false);
          const [analysis, setAnalysis] = useState(data.analysis ?? null), [withImages, setWithImages] = useState(true);
          const analysisRequest = useRef(null);
          const root = useRef(null), anchor = useRef(null);
          const savingRef = useRef(false), reviewsRevision = useRef(0);
          const byId = useMemo(() => new Map(data.index.map(item => [item.assetId, item])), [data.index]);
          const filtered = useMemo(() => queryPhotoIndex(filters.pair === 'related' ? data.index : data.index.filter(isPhoto),
            marks, filters, assistant.notes), [data.index, marks, filters, assistant.notes]);
          const scene = useSceneSearch(data, semantic, filtered, () => {
            showFirstResult();
            smart.change('');
            setStatus('');
            setCollapsedDates(new Set());
          });
          const base = scene.result;
          const smart = useShootGroups(data, base.rows, marks, ids => {
            anchor.current = null;
            setSelected(ids);
            setCollapsedDates(new Set());
          });
          const result = useMemo(() => smart.results ? { ...base, groups: smart.results.groups,
            rows: smart.results.groups.flatMap(group => group.assetIds.map(id => byId.get(id))) } : base,
            [base, smart.results, byId]);
          const rowIds = new Set(result.rows.map(item => item.assetId));
          const activeSelection = selected.filter(id => rowIds.has(id));
          const selectedIds = new Set(activeSelection);
          const [brief, setBrief] = useState('');
          const [pool, setPool] = useState(null);
          const [representatives, setRepresentatives] = useState(null);
          const [rawOnly, setRawOnly] = useState(false);
          const [ignoreDates, setIgnoreDates] = useState(false);
          const dates = ignoreDates ? null : briefDates(brief);
          // A brief handed off from the gallery freezes that subset. A new one
          // always starts from this album, independent of the last gallery filter.
          const scopeRows = useMemo(() => briefScope(data.index, pool, dates, rawOnly)
            .sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || '') || a.name.localeCompare(b.name)),
            [data.index, pool, dates?.start, dates?.end, rawOnly]);
          const offered = representatives || scopeRows.map(row => row.assetId);
          const imageCount = offered.filter(id => byId.get(id)?.hasPreview).length;
          const reviewMode = reviewChoice === 'fine' && !(imageCount && assistant.canAttach && withImages) ? 'quick' : reviewChoice;
          function resetScope(ids) {
            smart.stop();
            setPool(ids);
            setRepresentatives(null);
            setIgnoreDates(false);
            setRawOnly(false);
          }
          function editBrief(text) {
            const nextDates = briefDates(text);
            const previousDates = briefDates(brief);
            if (nextDates?.start !== previousDates?.start || nextDates?.end !== previousDates?.end) {
              smart.stop();
              setIgnoreDates(false);
              setRepresentatives(null);
            }
            setBrief(text);
          }
          const byDate = !!smart.mode || (!scene.shown && filters.groupBy === 'date');
          const isCollapsed = group => byDate && collapsedDates.has(group.key);
          const allCollapsed = byDate && result.groups.length > 0 && result.groups.every(isCollapsed);
          const hasFilters = Object.entries(filters).some(([key, value]) => key !== 'groupBy' && value);
          const pending = reviews.filter(review => review.status === 'pending').length;
          const hasJpegOnly = result.counts['jpeg-only'] > 0;
          const cameras = [...new Set(data.index.map(item => item.camera).filter(Boolean))].sort();
          const jpegOnly = result.rows.filter(item => item.pair === 'jpeg-only');

          useEffect(() => { if (!demo) void refreshReviews(false); }, [data.scanId]);

          function showFirstResult() {
            const center = root.current?.querySelector('.phg-center');
            if (center) center.scrollTop = 0;
          }
          function setQuery(patch) {
            showFirstResult();
            scene.clear();
            if (smart.mode) smart.change('');
            setStatus('');
            setFilters(old => ({ ...old, ...patch }));
            if (Object.keys(patch).some(key => key !== 'groupBy' && filters[key] !== patch[key])) setCollapsedDates(new Set());
            setSelected([]);
            anchor.current = null;
          }
          function toggleDate(key) {
            setCollapsedDates(old => {
              const next = new Set(old);
              if (!next.delete(key)) next.add(key);
              return next;
            });
          }
          function run() {
            const text = intent.trim();
            const query = routeIntent(intent);
            if (query) setQuery(query);
            else if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
              setQuery({ dateFrom: text, dateTo: text, groupBy: 'date' });
              setShowFilters(true);
            } else if (text && (assistant.notes.size || data.index.some(item => item.files.some(file => file.name.toLowerCase().includes(text.toLowerCase()))) ||
                /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(text))) {
              setQuery({ text });
              setShowFilters(true);
            } else { setStatus(t('intentHint')); return; }
            setIntent('');
          }
          async function startAgent() {
            if (analysisRequest.current || !offered.length || !brief.trim() || smart.progress || assistant.missing) return;
            const controller = new AbortController();
            analysisRequest.current = controller;
            const signal = AbortSignal.any([mounted.current.signal, controller.signal]);
            const request = brief.trim();
            setAnalysis({ state: 'running', request });
            try {
              const localSearch = assistant.retrieval(offered, withImages, reviewMode, request);
              const value = await callHost({ method: 'analyze', reviewMode, asTask: true, rawOnly, scanId: data.scanId, request, localSearch, filters: { groupBy: 'date' },
                visualPlan: assistant.plan(offered, withImages && assistant.canAttach && imageCount > 0, direct),
                assetIds: offered, preference: assistant.preference, withImages: assistant.canAttach && imageCount > 0 && withImages, ...(demo ? { sampleMarks: marks } : {}) }, signal,
                (localSearch || offered.length > AI_BATCH_SIZE || assistant.indexed && withImages && !direct && !demo)
                  ? progress => setAnalysis({ state: 'running', request, progress }) : undefined);
              if (signal.aborted) return;
              setDirect(false);
              setReviewChoice('quick');
              setRangeOpen(false);
              if (value.task) {
                const link = { state: 'task', taskId: value.task.id, name: value.task.name };
                setAnalysis(link);
                onSaved({ analysis: link });
                setBrief('');
                resetScope(null);
                studio.receiveTask(value.task, 'home');
                return;
              }
              const report = { state: 'done', request, coverage: value.coverage, reused: value.reused, summary: value.summary, model: value.model, count: value.count, inspected: value.inspected };
              setAnalysis(report);
              onSaved({ analysis: report });
              if (value.review) {
                if (demo) {
                  const next = [value.review, ...sampleData.reviews];
                  setReviews(next); onSaved({ reviews: next });
                } else await refreshReviews();
                if (!signal.aborted) setShowReviews(true);
              }
            } catch (error) {
              if (!mounted.current.signal.aborted) setAnalysis(controller.signal.aborted
                ? { state: 'stopped', request } : { state: 'error', request, message: error.message });
            } finally {
              if (analysisRequest.current === controller) analysisRequest.current = null;
              if (assistant.indexed && !mounted.current.signal.aborted) assistant.refresh();
            }
          }

          async function continueReview(review) {
            if (savingRef.current) return;
            savingRef.current = true;
            setSaving(true);
            setStatus('');
            const signal = mounted.current.signal;
            try {
              const { task } = await callHost({ method: 'taskFromReview', scanId: data.scanId, reviewId: review.id }, signal);
              if (!signal.aborted) studio.receiveTask(task);
            } catch (error) {
              if (!signal.aborted) setStatus(error.message);
            } finally {
              savingRef.current = false;
              if (!signal.aborted) setSaving(false);
            }
          }
          async function refreshReviews(report = true) {
            const revision = ++reviewsRevision.current;
            const signal = mounted.current.signal;
            try {
              const value = await callHost({ method: 'getReviews', scanId: data.scanId }, signal);
              if (signal.aborted || revision !== reviewsRevision.current) return;
              setReviews(value.reviews);
              onSaved({ reviews: value.reviews });
            } catch (error) {
              if (report && !signal.aborted) setStatus(`${t('actionFailed')} · ${error.message}`);
            }
          }
          async function save(patch, onComplete) {
            if (savingRef.current) return;
            savingRef.current = true;
            setSaving(true);
            setStatus('');
            const signal = mounted.current.signal;
            try {
              const result = demo ? patch.local : await callHost({ scanId: data.scanId, ...patch.remote }, signal);
              if (signal.aborted) return;
              onComplete(result);
              onSaved(result);
            } catch (error) {
              if (!signal.aborted) setStatus(`${t('actionFailed')} · ${error.message}`);
            } finally {
              savingRef.current = false;
              if (!signal.aborted) setSaving(false);
            }
          }
          function persist(next, undo = false) {
            const previous = marks;
            const ids = new Set([...Object.keys(previous), ...Object.keys(next)]);
            const updates = [...ids].filter(id => previous[id] !== next[id]).map(assetId => ({ assetId, mark: next[assetId] ?? 'unmarked' }));
            if (!updates.length) return;
            void save({ local: { marks: next }, remote: { method: 'setMarks', updates } }, result => {
              setMarks(result.marks);
              setHistory(old => undo ? old.slice(0, -1) : [...old.slice(-29), previous]);
              setStatus(t(demo ? 'localSaved' : 'saved'));
            });
          }
          function mark(value, ids) {
            const next = { ...marks };
            for (const id of ids) {
              if (value === 'unmarked') delete next[id];
              else next[id] = value;
            }
            persist(next);
          }
          const markButtons = ids => MARKS.slice(1).concat('unmarked').map(key =>
            button(t(key), () => mark(key, ids), { key, disabled: saving, className: 'phg-quiet',
              'aria-pressed': key === 'unmarked' ? undefined : ids.length === 1 && marks[ids[0]] === key }));

          function stage() {
            const items = jpegOnly.filter(item => !reviews.some(review => review.status !== 'dismissed' &&
              review.source === 'user' && review.items.some(entry => entry.assetId === item.assetId)))
              .slice(0, 20).map(item => ({ assetId: item.assetId, name: item.name, reason: t('reason') }));
            if (!items.length) { setShowReviews(true); return; }
            const review = { id: `sample-review-${Date.now()}`, status: 'pending', source: 'user', items };
            ++reviewsRevision.current;
            void save({ local: { reviews: [review, ...reviews] }, remote: { method: 'propose', items } }, result => {
              setReviews(result.reviews);
              setShowReviews(true);
            });
          }
          function decide(reviewId, decision) {
            ++reviewsRevision.current;
            void save({
              local: { reviews: reviews.map(review => review.id === reviewId ? { ...review, status: decision } : review) },
              remote: { method: 'resolveReview', reviewId, decision },
            }, result => { setReviews(result.reviews); if (decision === 'accepted') setStatus(t('reviewed')); });
          }

          const { open, close, viewer, lightbox, photoMenu, photoActions } = usePhotoViewer({
            data, byId, rows: result.rows, notes: assistant.notes, root, onModalChange, mounted, readImage,
            loadThumbnail: id => loadThumbnail(id, true), thumbnailView: item => thumbnailView(item, true),
            mark, marks, saving, status, setStatus,
          });
          const studio = useStudio({ data, assistant, desk, setDesk, resetScope, creating: analysis?.state === 'running', byId, filtered: result.rows, selected: activeSelection, root, thumbnailView, retainCard, open, close, onSaved, photoMenu });
          // Regrouping can replace every card while leaving result.rows in identical order.
          // Bind the observer to the rendered sections, including folds and newly expanded rows.
          useEffect(() => {
            if (demo || studio.loading) return;
            const nodes = root.current?.querySelectorAll('[data-thumbnail]');
            if (!nodes) return;
            const visible = new Map();
            const center = root.current.querySelector('.phg-center');
            let stopped = false;
            function visibility(node, shown) {
              if (stopped || visible.has(node) === shown) return;
              if (shown) {
                const id = node.dataset.thumbnail, record = thumbnails.get(id);
                if (!record) return;
                visible.set(node, record);
                record.retain();
                void loadThumbnail(id);
              } else {
                visible.get(node).release();
                visible.delete(node);
              }
            }
            let observer;
            function measure() {
              const { top, bottom } = center.getBoundingClientRect();
              for (const node of nodes) {
                const rect = node.getBoundingClientRect();
                visibility(node, rect.bottom >= top - 180 && rect.top <= bottom + 180);
              }
            }
            if (typeof IntersectionObserver !== 'undefined') {
              observer = new IntersectionObserver(entries => {
                for (const entry of entries) visibility(entry.target, entry.isIntersecting);
              }, { root: center, rootMargin: '180px' });
              nodes.forEach(node => observer.observe(node));
            } else {
              center.addEventListener('scroll', measure, true);
              window.addEventListener('resize', measure);
              measure();
            }
            return () => {
              stopped = true;
              if (observer) observer.disconnect();
              else {
                center.removeEventListener('scroll', measure, true);
                window.removeEventListener('resize', measure);
              }
              for (const record of visible.values()) record.release();
            };
          }, [studio.viewKey, filters, smart.results, scene.shown, collapsedDates, filters.mark ? marks : null, showReviews, showReviews ? reviews : null,
            studio.home ? scopeRows : null, studio.home ? representatives : null]);

          function select(id, event) {
            if (event.shiftKey && anchor.current && result.rows.some(item => item.assetId === anchor.current)) {
              const a = result.rows.findIndex(item => item.assetId === anchor.current);
              const b = result.rows.findIndex(item => item.assetId === id);
              setSelected(result.rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(item => item.assetId));
            } else {
              anchor.current = id;
              setSelected(old => event.ctrlKey || event.metaKey ? old.includes(id) ? old.filter(key => key !== id) : [...old, id] : [id]);
            }
          }
          function renderCard(id, windowed = false) {
            const item = byId.get(id);
            const ratio = galleryRatio(item, demo);
            const gallery = studio.gallery;
            const saved = gallery.edits.get(id), edited = !gallery.originals && saved;
            const original = thumbnailView(item);
            const badge = t('localeCode') === 'zh' ? (edited ? '已修' : '已修 · 原图') : (edited ? 'Edited' : 'Edited · Original');
            const inspect = () => { if (!studio.pickForEdit) open([id], { gallery }); };
            return h('article', { className: 'phg-real-card', key: id, style: { '--ratio': ratio },
              onContextMenu: event => photoMenu(event, id, { gallery, edited: edited?.detail }) },
              h('button', { type: 'button', className: 'phg-thumb', 'data-thumbnail': windowed ? undefined : id,
                'aria-label': saved ? item.name + ' · ' + badge : item.name,
                disabled: !!studio.pickForEdit && !isPhoto(item),
                'aria-pressed': selectedIds.has(id), onClick: event => studio.pickForEdit ? studio.pickForEdit(id) : select(id, event),
                onDoubleClick: inspect,
                onKeyDown: event => { if (event.key === 'Enter' && !studio.pickForEdit) { event.preventDefault(); inspect(); } } },
                edited ? h(OutputThumbnail, { ...edited.preview, alt: item.name, original }) : original,
                saved && h('span', { className: 'phg-edited' }, badge),
                smart.results?.badges.has(id) && marks[id] !== 'reject' && h('span', { className: 'ps-representative' }, t('localeCode') === 'zh' ? '代表图' : 'Pick'), selectedIds.has(id) && h('span', { className: 'phg-tick' }, viewerIcon('keep', 14)),
                marks[id] && h('span', { className: 'phg-flag', 'data-mark': marks[id] }, viewerIcon(marks[id], 13), t(marks[id]))),
              row('phg-between phg-caption', h('strong', { title: item.name }, item.name),
                h('span', { title: t(item.pair) }, item.pair === 'paired' ? 'RAW + JPEG' : t(item.pair))),
              studio.links(id));
          }
          function field(key, type) {
            return h('label', { key }, key === 'text' && assistant.notes.size
              ? (t('localeCode') === 'zh' ? '文件名或画面描述' : 'Filename or description')
              : t(key === 'text' ? 'filename' : key), h('input', { type, value: filters[key] ?? '', maxLength: 160,
              onChange: event => setQuery({ [key]: event.target.value }) }));
          }
          function listField(key, label, values, labels = t) {
            return h('label', { key }, t(label), h('select', { value: filters[key] ?? '',
              onChange: event => setQuery({ [key]: event.target.value }) },
            h('option', { value: '' }, t('any')), values.map(value => h('option', { key: value, value }, labels(value)))));
          }
          const summary = [`${result.total} ${t('shots')}`, `${result.cameras} ${t('cameras')}`,
            `${result.dates} ${t('days')}`, result.unknownDate ? `${t('unknownDate')} ${result.unknownDate}` : null,
            assistant.notes.size ? (t('localeCode') === 'zh' ? '图库已有 ' + assistant.notes.size + ' 张 AI 描述' : assistant.notes.size + ' searchable descriptions in album') : null,
            data.reused ? (t('localeCode') === 'zh' ? '复用索引 ' : 'Cached headers ') + data.reused : null].filter(Boolean).join(' · ');
          function groupName(key) {
            if (filters.groupBy === 'date') return key ?? t('unknownDate');
            if (filters.groupBy === 'camera') return key ?? t('unknownCamera');
            return t(key);
          }
          function dateHeading(group) {
            const name = smart.mode ? smart.label(group) : groupName(group.key);
            const count = group.assetIds.filter(id => selectedIds.has(id)).length;
            const onlyGroup = count === group.count && count === activeSelection.length;
            const action = t(onlyGroup ? 'clear' : group.key && !smart.mode ? 'selectDay' : 'selectGroup');
            return h('div', { className: 'phg-date-row phg-group-head' },
              h('h3', null, button(h('span', { className: 'phg-date-label' }, viewerIcon('next', 15),
                h('strong', null, name), h('span', null, group.count, ' ', t('shots'),
                  group.jpegOnly ? ' · ' + t('jpegCount').replace('{n}', group.jpegOnly) : '',
                  count ? ' · ' + t('selectedInGroup').replace('{n}', count) : '')),
                () => toggleDate(group.key), { className: 'phg-date', 'aria-expanded': !isCollapsed(group), title: t('foldHint'),
                  'aria-label': t(isCollapsed(group) ? 'expandDate' : 'collapseDate') + ' ' + name })),
              !studio.pickForEdit && button(action, () => {
                anchor.current = null;
                setSelected(onlyGroup ? [] : group.assetIds);
              }, { className: 'ps-link', 'aria-label': action + ' ' + name }));
          }
          function library(navigation, singleMode) {
            const zh = t('localeCode') === 'zh';
            const canSearch = !demo && semantic.ready;
            const sceneLabel = zh ? '按画面搜' : 'Find scenes';
            const searchScene = () => scene.search(intent);
            return h('div', { className: 'ps-library' },
              h('header', { className: 'ps-library-tools' }, navigation, singleMode,
                h('div', { className: 'phg-content phg-intent' },
                  h('div', { className: 'phg-composer' + (canSearch ? ' ph-sem-composer' : '') },
                    viewerIcon('search'),
                    h('input', { 'aria-label': t('intent'), placeholder: canSearch ?
                        (zh ? '搜文件名、日期或画面，例如「孩子在海边玩沙子」' : 'Filename, date or scene, e.g. kids on the beach') : assistant.notes.size
                        ? (t('localeCode') === 'zh' ? '搜文件名、日期或 AI 描述，例如「海边 逆光」' : 'Search filenames, dates or AI descriptions') : t('placeholder'), value: intent, maxLength: 500,
                      onChange: event => setIntent(event.target.value),
                      onKeyDown: event => {
                        if (event.key !== 'Enter' || event.nativeEvent?.isComposing) return;
                        event.preventDefault();
                        if (canSearch && intent.trim().length <= 200 && !routeIntent(intent) &&
                            !/^\d{4}-\d{2}-\d{2}$/.test(intent.trim()) &&
                            !filtered.rows.some(r => r.files.some(f => f.name.toLowerCase().includes(intent.trim().toLowerCase())))) void searchScene();
                        else run();
                      } }),
                    button(t('run'), run, { className: 'phg-quiet', title: t('intentHint'), disabled: !intent.trim() }),
                    canSearch && button(scene.busy ? (zh ? '搜索中…' : 'Searching…') : sceneLabel, searchScene, {
                      disabled: scene.busy || !intent.trim() || intent.trim().length > 200,
                      title: zh ? '只在本机搜索当前筛选范围，最多 200 字' : 'Search current filters locally, up to 200 characters' }),
                    !studio.pickForEdit && !activeSelection.length && button(t('localeCode') === 'zh' ? '用这批照片创作' : 'Create with these photos',
                      () => studio.fromGallery(), { className: 'phg-primary ps-new',
                        disabled: scene.busy || !studio.canCreate || analysis?.state === 'running' })),
                  row('phg-between phg-commands',
                    row('phg-tabs', ...['all', 'date', 'camera', 'pair'].map(key =>
                      button(t('tab_' + key), () => setQuery({ groupBy: key, pair: '' }), { key, title: t(key), 'aria-pressed': !smart.mode && !scene.shown && filters.groupBy === key && !filters.pair })),
                      button(t('localeCode') === 'zh' ? '智能归组' : 'Smart groups', () => { showFirstResult(); scene.clear(); smart.change(smart.mode ? '' : 'event'); },
                        { 'aria-pressed': !!smart.mode, disabled: !base.total }),
                      hasJpegOnly && button(t('jpeg-only'), () => setQuery({ groupBy: 'all', pair: 'jpeg-only' }), { 'aria-pressed': filters.pair === 'jpeg-only' })),
                    row('phg-actions',
                      studio.galleryToggle,
                      !demo && semantic.trigger,
                      byDate && result.groups.length > 1 && button(t(allCollapsed ? 'expandAll' : 'collapseAll'),
                        () => setCollapsedDates(allCollapsed ? new Set() : new Set(result.groups.map(group => group.key))), { title: t('foldHint') }),
                      filters.pair === 'jpeg-only' && hasJpegOnly && button(t('stage'), stage, { disabled: saving }),
                      history.length > 0 && button(t('undo'), () => persist(history.at(-1), true), { disabled: saving }),
                      button(t('filters'), () => setShowFilters(!showFilters), { 'aria-expanded': showFilters }),
                      button(pending ? t('pendingTitle') + ' · ' + pending : t('review'),
                        () => { if (!showReviews) showFirstResult(); setShowReviews(!showReviews); if (!showReviews && !demo) void refreshReviews(); },
                        { 'aria-expanded': showReviews, title: t('reviewHint') }))),
                  scene.notice, smart.toolbar(),
                  hasFilters && button(t('clearFilters'), () => setQuery({ text: '', pair: '', camera: '', mark: '', dateFrom: '', dateTo: '' }),
                    { className: 'ps-link phg-reset' }),
                  showFilters && row('phg-filters', field('text', 'search'), listField('camera', 'device', cameras, value => value),
                    listField('pair', 'pair', PHOTO_PAIRS), listField('mark', 'mark', MARKS),
                    field('dateFrom', 'date'), field('dateTo', 'date')),
                  filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo && h('p', { role: 'status', className: 'phg-error' }, t('invalidDates')))),
              h('div', { className: 'phg-content' },
                status && h('p', { className: 'phg-message', role: 'status' }, status),
                showReviews && h('section', { 'aria-label': t('review') },
                  reviews.length > 0 && h('p', { className: 'phg-message' }, t('reviewHint')),
                  !demo && button(t('refresh'), () => refreshReviews(), { className: 'phg-quiet', disabled: saving }),
                  !reviews.length && h('p', { className: 'phg-empty' }, t('reviewNone')),
                  reviews.map(review => h('article', { className: 'phg-review', key: review.id },
                    row('phg-between', h('strong', null, t(review.source === 'agent' ? 'agentSource' : 'ruleSource')),
                      h('span', { className: 'phg-muted' }, t(review.status === 'pending' ? 'pendingReview' : review.status))),
                    h('ul', { className: 'phg-review-list' }, review.items.map(item => h('li', { key: item.assetId },
                      byId.has(item.assetId) && button(thumbnailView(byId.get(item.assetId)), () => open([item.assetId]),
                        { className: 'ps-frame ps-mini', 'data-thumbnail': item.assetId, 'aria-label': item.name }),
                      h('span', null, h('strong', null, item.name), item.suggestedMark && ' · ' + t(item.suggestedMark),
                        h('p', null, item.reason))))),
                    review.source === 'agent' && review.items.some(item => item.suggestedMark !== 'reject' &&
                      byId.has(item.assetId) && isPhoto(byId.get(item.assetId))) &&
                      button(t(studio.hasReviewTask(review.id) ? 'openTask' : 'continueReview'), () => continueReview(review),
                        { className: 'phg-primary', disabled: saving }),
                    review.status === 'pending' && row('',
                      button(t('accept'), () => decide(review.id, 'accepted'), { className: review.source === 'agent' ? 'phg-quiet' : 'phg-primary', disabled: saving }),
                      button(t('dismiss'), () => decide(review.id, 'dismissed'), { className: 'phg-quiet', disabled: saving }))))),
                !result.total && h('p', { className: 'phg-empty' }, t('noResults')),
                h(GallerySections, { filters: result, collapsed: collapsedDates, selected, marks, tasks: studio.viewKey, language: t('localeCode'),
                  total: result.total, byId, renderCard, retain: retainCard,
                  draw: grid => result.groups.map(group => h('section', { className: 'phg-group', key: group.key ?? 'unknown', 'data-folded': isCollapsed(group) || undefined },
                  byDate ? dateHeading(group)
                  : !scene.shown && filters.groupBy !== 'all' && h('h3', { className: 'phg-row phg-group-head' },
                    groupName(group.key), h('span', null, group.count, ' ', t('shots'), group.jpegOnly ? ' · ' + t('jpegCount').replace('{n}', group.jpegOnly) : '')),
                  !isCollapsed(group) && grid(group.assetIds))) }),
                !studio.pickForEdit && activeSelection.length > 0 && row('phg-selection',
                  h('strong', null, activeSelection.length, ' ', t('selected')),
                  activeSelection.length <= 2 && button(t(activeSelection.length === 2 ? 'compare' : 'preview'),
                    () => open(activeSelection, { gallery: studio.gallery }), { className: studio.keepSelection ? 'phg-quiet' : 'phg-primary' }),
                  activeSelection.length === 1 && studio.singleAction(activeSelection[0]),
                  canSearch && activeSelection.length === 1 && byId.get(activeSelection[0])?.hasPreview &&
                    button(zh ? '以图搜图' : 'Find similar', () => {
                      const id = activeSelection[0];
                      setIntent('');
                      void scene.search(byId.get(id).name, id);
                    }, { disabled: scene.busy, title: zh ? '在当前筛选范围内查找相似画面' : 'Similar scenes in the filtered range' }),
                  ...markButtons(activeSelection), studio.keepSelection, studio.selectionAction(),
                  button(t('clear'), () => setSelected([]), { className: 'phg-quiet' }))));
          }
          return h('section', { className: 'phg-real', 'data-sample': demo || undefined, ref: root, tabIndex: -1,
            'data-desk': studio.home && !viewer ? undefined : desk },
            h('main', { className: 'phg-center', inert: viewer ? '' : undefined }, studio.render(library, summary, {
              brief, editBrief, resetScope, rangeOpen, setRangeOpen, reviewMode, setReviewChoice, pool, dates, rawOnly, direct, setDirect, offered, imageCount, withImages, setWithImages,
              scopeRows, representatives, progress: smart.progress, issue: smart.issue, stop: smart.stop,
              group: () => smart.compare(scopeRows, setRepresentatives), restore: () => setRepresentatives(null),
              toggleRAW: () => { setRawOnly(!rawOnly); setRepresentatives(null); },
              clearDates: () => { setIgnoreDates(true); setRepresentatives(null); },
              startAgent, analysis, cancel: () => analysisRequest.current?.abort(), dismiss: () => {
                setAnalysis(null); onSaved({ analysis: null });
              },
            })),
            viewer && lightbox(studio), photoActions);
        }
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: ID, order: 20, label: () => t('title') }, Icon));
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: ID }, SourceWorkbench));
      },
    };
  },
});
