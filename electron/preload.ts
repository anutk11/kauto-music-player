import { contextBridge, ipcRenderer } from 'electron'

const listen = (channel: string) => (callback: (data: any) => void) => {
  ipcRenderer.removeAllListeners(channel)
  ipcRenderer.on(channel, (_event, data) => callback(data))
}

contextBridge.exposeInMainWorld('electronAPI', {
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  scanFolder: (folderPath: string) => ipcRenderer.invoke('scan-folder', folderPath),
  refreshLibrary: () => ipcRenderer.invoke('refresh-library'),
  onScanProgress: listen('scan-progress'),

  fetchMissingCovers: (force?: boolean) => ipcRenderer.invoke('fetch-missing-covers', force),
  setCoversPaused: (paused: boolean) => ipcRenderer.invoke('covers-set-paused', paused),
  onCoverProgress: listen('cover-progress'),
  fetchArtistImage: (artistId: number) => ipcRenderer.invoke('fetch-artist-image', artistId),
  setArtistImage: (artistId: number) => ipcRenderer.invoke('set-artist-image', artistId),

  getArtists: () => ipcRenderer.invoke('get-artists'),
  getArtistTracks: (artistId: number) => ipcRenderer.invoke('get-artist-tracks', artistId),
  getTracksByArtists: (artistIds: number[]) => ipcRenderer.invoke('get-tracks-by-artists', artistIds),
  getAllTracks: () => ipcRenderer.invoke('get-all-tracks'),
  search: (query: string) => ipcRenderer.invoke('search', query),
  getRadioTracks: (artistIds: number[], excludeIds: number[], limit?: number, opts?: { analyzedOnly?: boolean; lastArtistId?: number | null }) =>
    ipcRenderer.invoke('get-radio-tracks', artistIds, excludeIds, limit, opts),

  findDuplicateArtists: (mode?: 'normal' | 'separated') => ipcRenderer.invoke('find-duplicate-artists', mode),
  markArtistsDifferent: (pairs: [number, number][]) => ipcRenderer.invoke('mark-artists-different', pairs),
  mergeArtists: (targetId: number, sourceIds: number[], newName?: string) =>
    ipcRenderer.invoke('merge-artists', targetId, sourceIds, newName),
  renameArtist: (artistId: number, name: string) => ipcRenderer.invoke('rename-artist', artistId, name),

  exportM3U: (trackIds: number[], name: string) => ipcRenderer.invoke('export-m3u', trackIds, name),

  getPlaylists: () => ipcRenderer.invoke('get-playlists'),
  createPlaylist: (name: string, artistIds: number[]) => ipcRenderer.invoke('create-playlist', name, artistIds),
  updatePlaylist: (id: number, patch: { name?: string; artistIds?: number[] }) => ipcRenderer.invoke('update-playlist', id, patch),
  deletePlaylist: (id: number) => ipcRenderer.invoke('delete-playlist', id),
  getPlaylistTracks: (id: number) => ipcRenderer.invoke('get-playlist-tracks', id),

  searchLibrary: (q: string) => ipcRenderer.invoke('search-library', q),
  browseFolder: (dir: string | null) => ipcRenderer.invoke('browse-folder', dir),
  getFolderTracks: (dir: string, recursive: boolean) => ipcRenderer.invoke('get-folder-tracks', dir, recursive),
  removeRoot: (rootPath: string) => ipcRenderer.invoke('remove-root', rootPath),
  recSummary: () => ipcRenderer.invoke('rec-summary'),
  recStart: (limit: number) => ipcRenderer.invoke('rec-start', limit),
  recStop: () => ipcRenderer.invoke('rec-stop'),
  recScanOne: (trackId: number) => ipcRenderer.invoke('rec-scan-one', trackId),
  recSkippedLong: () => ipcRenderer.invoke('rec-skipped-long'),
  recErrors: () => ipcRenderer.invoke('rec-errors'),
  recSetMaxSeconds: (s: number) => ipcRenderer.invoke('rec-set-max-seconds', s),
  recNeighbors: (trackId: number) => ipcRenderer.invoke('rec-neighbors', trackId),
  recDiagnose: (trackId: number) => ipcRenderer.invoke('rec-diagnose', trackId),
  recFind: (q: string) => ipcRenderer.invoke('rec-find', q),
  recSetWeights: (w: any) => ipcRenderer.invoke('rec-set-weights', w),
  recToggleDislike: (kind: 'track' | 'artist', id: number) => ipcRenderer.invoke('rec-toggle-dislike', kind, id),
  recSetAutoScan: (on: boolean) => ipcRenderer.invoke('rec-set-auto-scan', on),
  recOpenPath: (p: string) => ipcRenderer.invoke('rec-open-path', p),
  showInFolder: (p: string) => ipcRenderer.invoke('show-in-folder', p),
  openWith: (p: string) => ipcRenderer.invoke('open-with', p),
  deleteTrack: (trackId: number) => ipcRenderer.invoke('delete-track', trackId),
  recToggleLike: (trackId: number) => ipcRenderer.invoke('rec-toggle-like', trackId),
  recFeedbackSummary: () => ipcRenderer.invoke('rec-feedback-summary'),
  recSetActAuto: (on: boolean) => ipcRenderer.invoke('rec-set-act-auto', on),
  recResetFeedback: () => ipcRenderer.invoke('rec-reset-feedback'),
  recGetPrefs: (trackId: number, artistId: number | null) => ipcRenderer.invoke('rec-get-prefs', trackId, artistId),
  recSmoke: () => ipcRenderer.invoke('rec-smoke'),
  recRadio: (seedIds: number[], historyIds: number[], excludeIds: number[], count: number, opts?: { anchors?: number[] }) => ipcRenderer.invoke('rec-radio', seedIds, historyIds, excludeIds, count, opts),
  recComputeClusters: () => ipcRenderer.invoke('rec-compute-clusters'),
  recClusterSummary: () => ipcRenderer.invoke('rec-cluster-summary'),
  recGetStyles: () => ipcRenderer.invoke('rec-get-styles'),
  recSetArtistStyle: (artistId: number, name: string | null) => ipcRenderer.invoke('rec-set-artist-style', artistId, name),
  recArtistStyle: (artistId: number) => ipcRenderer.invoke('rec-artist-style', artistId),
  recGetRadioOpts: () => ipcRenderer.invoke('rec-get-radio-opts'),
  recSetRadioOpts: (o: any) => ipcRenderer.invoke('rec-set-radio-opts', o),
  recFlow: (ids: number[]) => ipcRenderer.invoke('rec-flow', ids),
  recRadioStats: () => ipcRenderer.invoke('rec-radio-stats'),
  recSetLive: (trackId: number, v: boolean | null) => ipcRenderer.invoke('rec-set-live', trackId, v),
  recLiveSummary: () => ipcRenderer.invoke('rec-live-summary'),
  recSetLiveScan: (on: boolean) => ipcRenderer.invoke('rec-set-live-scan', on),
  recSkip: (trackId: number) => ipcRenderer.invoke('rec-skip', trackId),
  recExport: (half: boolean) => ipcRenderer.invoke('rec-export', half),
  recImportMarks: () => ipcRenderer.invoke('rec-import-marks'),
  recExportMarks: () => ipcRenderer.invoke('rec-export-marks'),
  onRecProgress: listen('rec-progress'),
  cardSyncStatus: () => ipcRenderer.invoke('card-sync-status'),
  cardSyncChoose: () => ipcRenderer.invoke('card-sync-choose'),
  cardSyncOff: () => ipcRenderer.invoke('card-sync-off'),
  cardSyncNow: () => ipcRenderer.invoke('card-sync-now'),
  onCardSync: listen('card-sync'),

  moveTrack: (trackId: number, artistId: number | null, newName?: string) => ipcRenderer.invoke('move-track', trackId, artistId, newName),
})
