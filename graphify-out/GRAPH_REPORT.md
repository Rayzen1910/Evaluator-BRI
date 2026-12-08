# Graph Report - Evaluator-BRI  (2026-12-08)

## Corpus Check
- 35 files · ~39,428 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 3 file(s) not represented in the graph (top: .example 1, (none) 1, .lock 1)

## Summary
- 385 nodes · 868 edges · 17 communities (15 shown, 2 thin omitted)
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 5 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `7620df06`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- pushService.ts
- App.tsx
- evaluateHandlers.ts
- App
- evaluatorCore.ts
- medianBridge.ts
- evaluator.ts
- package.json
- server.ts
- dependencies
- compilerOptions
- vite.config.ts
- sw.ts
- scripts
- mammoth
- vercel.json
- motion@^12.23.24

## God Nodes (most connected - your core abstractions)
1. `App()` - 61 edges
2. `compilerOptions` - 16 edges
3. `sendNodeJson()` - 15 edges
4. `handleStartQueueEvaluation()` - 13 edges
5. `safeSetItem()` - 13 edges
6. `evaluateVideoViaServer()` - 12 edges
7. `readNodeJsonBody()` - 11 edges
8. `handleFileStatus()` - 9 edges
9. `safeGetItem()` - 9 edges
10. `registerMedianNativePush()` - 9 edges

## Surprising Connections (you probably didn't know these)
- `handler()` --calls--> `sendNodeJson()`  [EXTRACTED]
  api/assetlinks.ts → src/lib/vercelPushHelper.ts
- `handler()` --calls--> `handleAnalyzeStream()`  [EXTRACTED]
  api/evaluate/analyze.ts → src/lib/evaluateHandlers.ts
- `handler()` --calls--> `handleFileDelete()`  [EXTRACTED]
  api/evaluate/file-delete.ts → src/lib/evaluateHandlers.ts
- `handler()` --calls--> `handleFileStatus()`  [EXTRACTED]
  api/evaluate/file-status.ts → src/lib/evaluateHandlers.ts
- `handler()` --calls--> `handleUploadChunk()`  [EXTRACTED]
  api/evaluate/upload-chunk.ts → src/lib/evaluateHandlers.ts

## Import Cycles
- None detected.

## Communities (17 total, 2 thin omitted)

### Community 0 - "pushService.ts"
Cohesion: 0.11
Nodes (39): handler(), handler(), handler(), handler(), handler(), handler(), handler(), getWibDateParts() (+31 more)

### Community 1 - "App.tsx"
Cohesion: 0.11
Nodes (36): handleDelayedLockscreenPushTest(), handleTestNotification(), handleToggleWeeklyReminder(), QueueItemStatus, VideoQueueItem, connectVocalFilterChain(), createFilteredRecordingStream(), preprocessVideoVocalFilter() (+28 more)

### Community 2 - "evaluateHandlers.ts"
Cohesion: 0.10
Nodes (34): config, handler(), config, handler(), config, handler(), config, handler() (+26 more)

### Community 3 - "App"
Cohesion: 0.08
Nodes (28): App(), addVideosToQueue(), copyTextToClipboard(), handleCancelRecording(), handleConfirmClearLocalCache(), handleCopyAllWhatsApp(), handleCopyAppUrlForChrome(), handleCopySupportPhone() (+20 more)

### Community 4 - "evaluatorCore.ts"
Cohesion: 0.09
Nodes (27): handleStartQueueEvaluation(), persistHistory(), updateQueueItem(), buildFallbackChain(), isValidEvalJsonResponse(), ALL_MODEL_OPTIONS, AUTO_MODEL_OPTION, buildBoundedGuidesText() (+19 more)

### Community 5 - "medianBridge.ts"
Cohesion: 0.12
Nodes (24): react, OfflineIndicator(), PWAInstallButton(), PWAInstallButtonProps, BeforeInstallPromptEvent, useOnlineStatus(), usePWAInstall(), buildMedianExternalOpenUrl() (+16 more)

### Community 6 - "evaluator.ts"
Cohesion: 0.18
Nodes (25): abortableDelay(), AnalyzeHttpError, buildEffectivePromptForDuration(), clearGuidesFromStorage(), DIRECT_MODEL_MAP, evaluateVideoDirect(), evaluateVideoViaServer(), generateDirectContent() (+17 more)

### Community 7 - "package.json"
Cohesion: 0.12
Nodes (23): devDependencies, autoprefixer@^10.4.21, esbuild@^0.25.0, tailwindcss@^4.3.3, tsx@^4.21.0, @types/express@^4.17.21, @types/node@^22.14.0, @types/react@^19.3.0 (+15 more)

### Community 8 - "server.ts"
Cohesion: 0.11
Nodes (18): app, buildFallbackChain(), chunkUpload, chunkUploads, ChunkUploadSession, delayWithAbort(), getGeminiClient(), getHttpStatusFromError() (+10 more)

### Community 9 - "dependencies"
Cohesion: 0.09
Nodes (22): dependencies, dotenv@^17.2.3, express@^4.21.2, @google/genai@^3.7.0, lucide-react@^0.546.0, multer@^2.5.0, pdfjs-dist@^6.5.438, react@^19.0.1 (+14 more)

### Community 10 - "compilerOptions"
Cohesion: 0.11
Nodes (17): compilerOptions, allowImportingTsExtensions, allowJs, experimentalDecorators, isolatedModules, jsx, lib, module (+9 more)

### Community 11 - "vite.config.ts"
Cohesion: 0.17
Nodes (8): @tailwindcss/vite@^4.3.3, vite@^8.3.0, vite-plugin-pwa@^2.0.0, @vitejs/plugin-react@^6.1.1, @tailwindcss/vite, vite, vite-plugin-pwa, @vitejs/plugin-react

### Community 12 - "sw.ts"
Cohesion: 0.17
Nodes (9): ManifestEntry, sw, SwExtendableEvent, SwNotificationAction, SwNotificationEvent, SwNotificationOptions, SwPushEvent, SwScope (+1 more)

### Community 13 - "scripts"
Cohesion: 0.29
Nodes (7): scripts, build, clean, dev, lint, preview, start

### Community 14 - "mammoth"
Cohesion: 0.33
Nodes (4): mammoth@^1.13.1, @types/multer@^2.3.0, mammoth, @types/multer

## Knowledge Gaps
- **2 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `App()` connect `App` to `App.tsx`, `evaluatorCore.ts`, `medianBridge.ts`, `evaluator.ts`?**
  _High betweenness centrality (0.113) - this node is a cross-community bridge._
- **Should `pushService.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.10621942697414395 - nodes in this community are weakly interconnected._
- **Why does `react` connect `medianBridge.ts` to `dependencies`, `App.tsx`, `package.json`?**
  _High betweenness centrality (0.083) - this node is a cross-community bridge._
- **Should `App.tsx` be split into smaller, more focused modules?**
  _Cohesion score 0.11341463414634147 - nodes in this community are weakly interconnected._
- **Why does `@google/genai` connect `dependencies` to `server.ts`, `evaluateHandlers.ts`, `package.json`?**
  _High betweenness centrality (0.041) - this node is a cross-community bridge._
- **Should `evaluateHandlers.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.09743589743589744 - nodes in this community are weakly interconnected._
- **Should `App` be split into smaller, more focused modules?**
  _Cohesion score 0.08412698412698413 - nodes in this community are weakly interconnected._