import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import {
  ArrowUp,
  Bell,
  BellRing,
  Bookmark,
  BookmarkCheck,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Eye,
  EyeOff,
  Film,
  HardDrive,
  Layers,
  ListVideo,
  Loader2,
  MessageSquare,
  Mic2,
  MonitorPlay,
  Play,
  Rss,
  Server,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  User,
  X,
} from "lucide-react";
import {
  api,
  isNavigationAbort,
  type DiscoverBookmark,
  type DiscoverDetail,
  type DiscoverItem,
  type DownloadedEpisode,
  type ItemComment,
  type SeriesItem,
  imgURL,
} from "../api";
import { useApp } from "../store";
import { useI18n } from "../i18n";
import { pushRoute } from "../router";
import { applyPalette, applyPresetAccent, extractPosterSwatch } from "../lib/artworkColors";
import { readPrefs } from "../lib/prefs";
import {
  audioIdentity,
  audioSelectionSpecs,
  matchRememberedAudio,
  readAudioPref,
  writeAudioPref,
} from "../lib/audio";
import { voiceoverLabels } from "../lib/libraryAudio";
import { existingDownloads, matchesDownload, preferredRecordedAudio } from "../lib/downloaded";
import { completedSignal, initialEpisodeSelection, isQueued, itemIdFromURL, nothingLeftToQueue, queueCoverage } from "../lib/queue";
import { Modal, PosterImage } from "./ui";
import { Ratings } from "./Ratings";
import { Player } from "./Player";
import { QuickPlayer } from "./QuickPlayer";
import { SeriesRow } from "./SeriesRow";
import { ExtraSourcesModal, type ExtraPlaySelection, type ExtraSourceTarget } from "./ExtraSourcesModal";
import { AudioPicker } from "./AudioPicker";
import { SeasonAudioPicker } from "./SeasonAudioPicker";
import { chosenSeasonAudios, rememberSeasonAudio, seasonAudioIssue, seedSeasonAudio, type SeasonAudioSelection } from "../lib/seasonAudio";
import { consumePrefetchedOrFetchItem, invalidateFeedCache, invalidateItemCache } from "../lib/ramCache";

const QUALITIES = ["", "2160p", "1080p", "720p", "480p", "360p"];

// Seasons are expanded on open only while the whole list stays scannable; past
// this many episodes everything but the first season starts collapsed so the
// card doesn't open onto a wall of rows.
const AUTO_EXPAND_LIMIT = 60;

// Longer plots are clamped behind a "show more" toggle so the hero and the
// download controls stay close together.
const PLOT_CLAMP_CHARS = 320;

function epKey(season: number, episode: number) {
  return `S${season}E${episode}`;
}

// Per-title remembered season/episode exclusions so unchecking e.g. Season 1
// persists across reopens while newly released episodes stay selected.
const EPISODE_PREF_BY_ITEM_KEY = "kp.download.episodePrefByItem";
const MAX_REMEMBERED_EP_PREFS = 200;

interface EpisodePref {
  excludedSeasons: number[];
  excludedEpisodes: string[];
}

function readEpisodePrefEntries(): [string, EpisodePref][] {
  try {
    const raw = JSON.parse(localStorage.getItem(EPISODE_PREF_BY_ITEM_KEY) || "null");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (e): e is [string, EpisodePref] =>
        Array.isArray(e) && typeof e[0] === "string" && !!e[1] && typeof e[1] === "object",
    );
  } catch {
    return [];
  }
}

function readEpisodePref(itemId: string): EpisodePref | null {
  const hit = readEpisodePrefEntries().find(([k]) => k === itemId)?.[1];
  if (!hit) return null;
  return {
    excludedSeasons: Array.isArray(hit.excludedSeasons) ? hit.excludedSeasons : [],
    excludedEpisodes: Array.isArray(hit.excludedEpisodes) ? hit.excludedEpisodes : [],
  };
}

function writeEpisodePref(
  itemId: string,
  detail: DiscoverDetail | null,
  selected: Set<string>,
  queued: Set<string>,
  matching: Map<string, DownloadedEpisode>,
) {
  if (!itemId || !detail?.seasons?.length) return;
  const excludedSeasons: number[] = [];
  const excludedEpisodes: string[] = [];
  for (const s of detail.seasons) {
    const selectable = s.episodes
      .map((e) => epKey(e.season, e.episode))
      .filter((k) => !queued.has(k) && !matching.has(k));
    if (selectable.length === 0) continue;
    const unselected = selectable.filter((k) => !selected.has(k));
    if (unselected.length === selectable.length) {
      excludedSeasons.push(s.number);
    } else if (unselected.length > 0) {
      excludedEpisodes.push(...unselected);
    }
  }
  try {
    let entries = readEpisodePrefEntries().filter(([k]) => k !== itemId);
    if (excludedSeasons.length > 0 || excludedEpisodes.length > 0) {
      entries = [[itemId, { excludedSeasons, excludedEpisodes }], ...entries];
    }
    localStorage.setItem(EPISODE_PREF_BY_ITEM_KEY, JSON.stringify(entries.slice(0, MAX_REMEMBERED_EP_PREFS)));
  } catch {
    /* ignore storage errors */
  }
}

// downloadedHint describes what an episode on disk actually came out in —
// resolution and voiceover — and flags the voiceover as a substitute when the
// requested one wasn't offered for that episode.
function downloadedHint(ep: DownloadedEpisode, t: (k: string, v?: Record<string, string | number>) => string): string {
  const bits = [ep.resolution, voiceoverLabels(ep.audio).join(", ")].filter(Boolean) as string[];
  const base = bits.length ? t("Downloaded · {details}", { details: bits.join(" · ") }) : t("Downloaded");
  return ep.audioFallback ? `${base} — ${t("voiceover substituted")}` : base;
}

export function TitleDetail({
  id,
  onClose,
  onPick,
}: {
  id: string;
  onClose: () => void;
  onPick: (item: DiscoverItem) => void;
}) {
  const { settings, ffmpeg, toast, jobs, watches = [] } = useApp();
  const { t } = useI18n();

  const [detail, setDetail] = useState<DiscoverDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [similar, setSimilar] = useState<DiscoverItem[]>([]);
  const [series, setSeries] = useState<SeriesItem[]>([]);
  const [nextTitle, setNextTitle] = useState<DiscoverItem | null>(null);

  const [quality, setQuality] = useState(settings.quality);
  const qualityEditedRef = useRef(false);
  // Selected voiceover labels. An empty selection waits for an explicit choice.
  const [audioSel, setAudioSel] = useState<Set<string>>(new Set());
  const [seasonAudioSel, setSeasonAudioSel] = useState<SeasonAudioSelection>({});
  const episodeSelectionEdited = useRef(false);
  const audioSectionRef = useRef<HTMLDivElement>(null);
  const [audioHighlight, setAudioHighlight] = useState(false);
  const [downloadingEpKey, setDownloadingEpKey] = useState<string | null>(null);
  const usesSeasonAudio = !!detail?.seasons?.some((season) => season.audios !== undefined);
  const seasonGroups = useMemo(() => (detail?.seasons || []).map((season) => ({
    number: season.number, audios: season.audios || [],
    episodeKeys: season.episodes.map((ep) => epKey(ep.season, ep.episode)),
  })), [detail]);
  // True when a remembered voiceover existed but isn't available here, so the
  // user is prompted to pick another.
  const [audioPrefMissing, setAudioPrefMissing] = useState(false);
  // Episodes of this title already on disk, keyed by episode key. Carries what
  // each one was downloaded in — resolution and voiceover.
  const [downloadedFiles, setDownloadedFiles] = useState<DownloadedEpisode[]>([]);
  const matchingDownloads = useMemo(() => {
    // Until a voiceover is chosen, only the video tier determines what is
    // already on disk. Empty audio must not mark existing episodes as missing.
    const audios = audioSel.size ? detail?.audios || [] : [];
    return new Map(downloadedFiles
      .filter((file) => {
        if (!usesSeasonAudio) return matchesDownload(file, quality, settings.container, audios, audioSel);
        const group = seasonGroups.find((season) => season.number === file.season);
        const selected = seasonAudioSel[file.season] || new Set<string>();
        return matchesDownload(file, quality, settings.container, selected.size ? group?.audios || [] : [], selected);
      })
      .map((file) => [file.key, file]));
  }, [downloadedFiles, quality, settings.container, detail, audioSel, usesSeasonAudio, seasonGroups, seasonAudioSel]);
  const downloaded = useMemo(() => existingDownloads(downloadedFiles), [downloadedFiles]);
  const selectionVersion = useRef("");
  // Whether the on-disk scan has answered. The episode selection waits for it:
  // seeding before it lands would tick episodes that are already downloaded.
  const [downloadedReady, setDownloadedReady] = useState(false);
  const completedCount = completedSignal(jobs.filter((job) => itemIdFromURL(job.url) === id));
  const observedCompletions = useRef(completedCount);
  // Selected episode keys (serials). null until detail loads.
  const [epSel, setEpSel] = useState<Set<string> | null>(null);
  // Whether the episode and voiceover selections have been seeded for this
  // title. Both are the user's to edit afterwards, so seeding happens once.
  const [seeded, setSeeded] = useState(false);
  const [openSeasons, setOpenSeasons] = useState<Set<number>>(new Set());
  const [plotOpen, setPlotOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [following, setFollowing] = useState(false);
  // Bookmarks membership & popover state for this title.
  const [bmOpen, setBmOpen] = useState(false);
  const [bmLoading, setBmLoading] = useState(false);
  const [bmFolders, setBmFolders] = useState<DiscoverBookmark[]>([]);
  const [bmMembers, setBmMembers] = useState<Set<string>>(new Set());
  const [bmBusyFolder, setBmBusyFolder] = useState<string | null>(null);
  const [watchBusyKey, setWatchBusyKey] = useState<string | null>(null);
  // When set, the in-app player is open for this title (a serial episode, or the
  // whole title for a movie when season/episode are undefined).
  const [playing, setPlaying] = useState<{ season?: number; episode?: number } | null>(null);
  const [extraTarget, setExtraTarget] = useState<ExtraSourceTarget | null>(null);
  const [extPlay, setExtPlay] = useState<ExtraPlaySelection | null>(null);

  // Extras: watchlist bell, voting, Trailer, Comments, Person filmography.
  const [inWatchlist, setInWatchlist] = useState(false);
  const [watchlistBusy, setWatchlistBusy] = useState(false);
  const [voteState, setVoteState] = useState<null | 1 | 0>(null);
  const [voteBusy, setVoteBusy] = useState(false);
  const [trailerUrl, setTrailerUrl] = useState("");
  const [trailerLoading, setTrailerLoading] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState<ItemComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [personView, setPersonView] = useState<{
    name: string;
    role: "actor" | "director";
    items: DiscoverItem[];
    loading: boolean;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    setDetail(null);
    setEpSel(null);
    setSeeded(false);
    setAudioSel(new Set());
    setSeasonAudioSel({});
    episodeSelectionEdited.current = false;
    qualityEditedRef.current = false;
    setAudioHighlight(false);
    setDownloadingEpKey(null);
    setAudioPrefMissing(false);
    setDownloadedFiles([]);
    selectionVersion.current = "";
    setDownloadedReady(false);
    setPlotOpen(false);
    setBmOpen(false);
    setBmFolders([]);
    setBmMembers(new Set());
    setInWatchlist(false);
    setVoteState(null);
    setTrailerUrl("");
    setCommentsOpen(false);
    setComments([]);
    setPersonView(null);
    setExtraTarget(null);
    setExtPlay(null);
    if (typeof api.itemBookmarks === "function") {
      api
        .itemBookmarks(id)
        .then((res) => {
          if (!alive) return;
          setBmFolders(res.folders || []);
          setBmMembers(new Set(res.memberIds || []));
        })
        .catch(() => {});
    }
    consumePrefetchedOrFetchItem(id)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        setInWatchlist(Boolean(d.inWatchlist || d.subscribed));
        setQuality(settings.quality);
        const keys = (d.seasons || []).flatMap((s) => s.episodes.map((e) => epKey(e.season, e.episode)));
        const seasons = d.seasons || [];
        if (keys.length > AUTO_EXPAND_LIMIT) {
          const epPref = readEpisodePref(id);
          const excl = new Set(epPref?.excludedSeasons || []);
          // Prefer expanding the first season that isn't excluded and still has unwatched episodes.
          const targetSeason =
            seasons.find((s) => !excl.has(s.number) && s.episodes.some((e) => !e.watched)) ||
            seasons.find((s) => !excl.has(s.number)) ||
            seasons[0];
          setOpenSeasons(new Set(targetSeason ? [targetSeason.number] : []));
        } else {
          setOpenSeasons(new Set(seasons.map((s) => s.number)));
        }
      })
      .catch((e) => alive && !isNavigationAbort(e) && setError(e.message || "Failed to load"))
      .finally(() => alive && setLoading(false));
    setSeries([]);
    api
      .discoverSeries(id)
      .then((r) => alive && setSeries(r.items || []))
      .catch(() => {});
    api
      .discoverSimilar(id)
      .then((r) => alive && setSimilar(r.items || []))
      .catch(() => {});
    api
      .libraryDownloaded(id, settings.outputPath)
      .then(
        (r) =>
          alive &&
          // Only files actually on disk count. The state file keeps a record for
          // an episode deleted in Finder (the Library shows it as "File
          // missing"), and counting it as downloaded removed the only way to
          // re-download it: the button read "Already downloaded — open" and the
          // episode dropped out of both the seeded selection and "Only missing".
          setDownloadedFiles((r.episodes || []).filter((e) => e.exists)),
      )
      .catch(() => {}) // a failed scan just means nothing is known to be on disk
      .finally(() => alive && setDownloadedReady(true));
    return () => {
      alive = false;
    };
  }, [id, settings.outputPath]);

  // A title can stay open while its queue runs. Refresh the inventory when an
  // episode lands, otherwise the card keeps yesterday's quality/audio coverage.
  useEffect(() => {
    if (!downloadedReady) return;
    const previous = observedCompletions.current;
    observedCompletions.current = completedCount;
    if (completedCount <= previous) return;
    let alive = true;
    api.libraryDownloaded(id, settings.outputPath)
      .then((result) => { if (alive) setDownloadedFiles((result.episodes || []).filter((file) => file.exists)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [id, settings.outputPath, completedCount, downloadedReady]);

  // What the queue already holds for this title. Read straight off the live job
  // list, so it is true the moment a job is submitted and stays true for as long
  // as that job has work left — no timers, no local "I just clicked it" flag that
  // could disagree with reality.
  // Scoped to this folder and the selected rendition: another voiceover or
  // quality can still be added while the original request is queued.
  const coverage = useMemo(
    () => {
      if (!usesSeasonAudio) return queueCoverage(jobs, id, settings.outputPath, {
        quality, container: settings.container,
        audioSpecs: audioSelectionSpecs((detail?.audios || []).filter((a) => audioSel.has(a.label))),
      });
      const refs = new Set<string>();
      for (const group of seasonGroups) {
        const covered = queueCoverage(jobs, id, settings.outputPath, { quality, container: settings.container,
          audioSpecs: audioSelectionSpecs(chosenSeasonAudios(group, seasonAudioSel)) });
        for (const episode of detail?.seasons?.find((season) => season.number === group.number)?.episodes || []) {
          if (isQueued(covered, episode.season, episode.episode)) refs.add(`${episode.season}:${episode.episode}`);
        }
      }
      return { refs, whole: false };
    },
    [jobs, id, settings.outputPath, quality, settings.container, detail, audioSel, usesSeasonAudio, seasonGroups, seasonAudioSel],
  );

  // The same thing in this card's own key format, so it compares directly
  // against the episode selection.
  const queuedKeys = useMemo(() => {
    const out = new Set<string>();
    for (const s of detail?.seasons || []) {
      for (const e of s.episodes) {
        if (isQueued(coverage, e.season, e.episode)) out.add(epKey(e.season, e.episode));
      }
    }
    return out;
  }, [detail, coverage]);

  // An episode already in the queue is not selectable, so it can never be sent
  // twice: it drops out of the selection as soon as it lands in the queue —
  // including the episodes just queued by this very card. Returning the previous
  // set unchanged when there is nothing to prune keeps this from looping.
  useEffect(() => {
    if (queuedKeys.size === 0) return;
    setEpSel((cur) => {
      if (!cur) return cur;
      const next = new Set([...cur].filter((k) => !queuedKeys.has(k)));
      return next.size === cur.size ? cur : next;
    });
  }, [queuedKeys]);

  const allEpKeys = useMemo(
    () => (detail?.seasons || []).flatMap((s) => s.episodes.map((e) => epKey(e.season, e.episode))),
    [detail],
  );

  // Keep default quality synced with Settings unless the user manually changed it on this card.
  useEffect(() => {
    if (!qualityEditedRef.current) setQuality(settings.quality);
  }, [settings.quality]);

  // Seed the episode and voiceover selections once BOTH the episode list and the
  // on-disk scan have answered — they arrive on separate requests, and seeding on
  // the list alone would tick every episode, including what is already
  // downloaded (the engine skips those, so the count promised work that would
  // never happen) and would decide the voiceover without knowing what the
  // existing episodes are actually in. Runs once per title; afterwards the user
  // owns both selections.
  useEffect(() => {
    if (!detail || !downloadedReady || seeded) return;
    setSeeded(true);
    let initialEps = initialEpisodeSelection(allEpKeys, matchingDownloads, queuedKeys);
    const savedEpPref = readEpisodePref(id);
    if (savedEpPref && detail.seasons?.length) {
      const exclSeasons = new Set(savedEpPref.excludedSeasons);
      const exclEps = new Set(savedEpPref.excludedEpisodes);
      const filtered = new Set<string>();
      for (const s of detail.seasons) {
        if (exclSeasons.has(s.number)) continue;
        for (const e of s.episodes) {
          const k = epKey(e.season, e.episode);
          if (initialEps.has(k) && !exclEps.has(k)) filtered.add(k);
        }
      }
      initialEps = filtered;
      episodeSelectionEdited.current = true;
    }
    setEpSel(initialEps);

    if (usesSeasonAudio) {
      setSeasonAudioSel(seedSeasonAudio(id, seasonGroups, downloadedFiles));
      return;
    }

    if (!detail.audios.length) return;
    // What to pre-tick, most truthful source first: the voiceover the episodes on
    // disk are actually in, then this title's own remembered choice, then the
    // last choice made anywhere as a mere starting guess.
    const onDisk = downloadedFiles.flatMap((e) => e.audio || []);
    const fromDisk = preferredRecordedAudio(detail.audios, downloadedFiles);
    const remembered = readAudioPref(id);
    const matched = fromDisk.length ? fromDisk : matchRememberedAudio(detail.audios, remembered.prefs);

    if (matched.length) {
      setAudioSel(new Set(matched.map((a) => a.label)));
      return;
    }
    // Nothing to carry over: leave every voiceover unticked and let the user
    // choose. Pre-ticking all of them meant a click on Download quietly fetched
    // every dub the title had, multiplying the size of each episode.
    //
    // Warn only when the expectation belonged to THIS title — episodes on disk in
    // a dub that is gone, or a choice made here before. A choice carried over
    // from an unrelated title not being offered is ordinary, and warning about it
    // was what put the message on titles the user had never touched.
    setAudioSel(new Set());
    setAudioPrefMissing(onDisk.length > 0 || (remembered.scoped && remembered.prefs.length > 0));
  }, [detail, downloadedReady, seeded, allEpKeys, downloaded, matchingDownloads, downloadedFiles, queuedKeys, id, usesSeasonAudio, seasonGroups]);

  // A changed quality or voiceover needs a fresh missing-episode selection.
  // Keep manual episode choices while this selection remains unchanged.
  useEffect(() => {
    if (!seeded || !downloadedReady) return;
    const signature = JSON.stringify([id, quality, settings.container, [...audioSel].sort(),
      usesSeasonAudio ? seasonGroups.map((group) => [...seasonAudioSel[group.number] || []].sort()) : null]);
    if (selectionVersion.current === signature) return;
    selectionVersion.current = signature;
    if (episodeSelectionEdited.current) {
      setEpSel((cur) => cur ? new Set([...cur].filter((key) => !queuedKeys.has(key) && !matchingDownloads.has(key))) : cur);
    } else {
      setEpSel(initialEpisodeSelection(allEpKeys, matchingDownloads, queuedKeys));
    }
  }, [seeded, downloadedReady, id, quality, settings.container, audioSel, allEpKeys, matchingDownloads, queuedKeys, usesSeasonAudio, seasonGroups, seasonAudioSel]);

  const toggleAudio = (label: string) =>
    setAudioSel((cur) => {
      const next = new Set(cur);
      next.has(label) ? next.delete(label) : next.add(label);
      if (detail && !usesSeasonAudio && next.size > 0) {
        const chosen = detail.audios.filter((a) => next.has(a.label));
        if (chosen.length) writeAudioPref(id, chosen.map(audioIdentity));
      }
      return next;
    });

  const toggleSeasonAudio = (season: number, label: string) =>
    setSeasonAudioSel((cur) => {
      const nextSet = new Set(cur[season] || []);
      nextSet.has(label) ? nextSet.delete(label) : nextSet.add(label);
      const nextSel = { ...cur, [season]: nextSet };
      const group = seasonGroups.find((g) => g.number === season);
      if (group && nextSet.size > 0) {
        rememberSeasonAudio(id, group, nextSel);
      }
      return nextSel;
    });

  const jumpToAudioPicker = () => {
    audioSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    setAudioHighlight(true);
    window.setTimeout(() => setAudioHighlight(false), 1800);
  };

  const needsAudio = usesSeasonAudio
    ? seasonGroups.some((group) => seasonAudioIssue(group, seasonAudioSel, epSel || new Set()))
    : !!detail?.audios.length && audioSel.size === 0;
  const allAudioOn = !!detail && detail.audios.length > 0 && audioSel.size === detail.audios.length;
  const toggleAllAudio = () =>
    setAudioSel(() => {
      const next = allAudioOn ? new Set<string>() : new Set((detail?.audios || []).map((a) => a.label));
      if (detail && !usesSeasonAudio && next.size > 0) {
        writeAudioPref(id, detail.audios.map(audioIdentity));
      }
      return next;
    });

  const persistEpisodeChoice = (next: Set<string>) => {
    writeEpisodePref(id, detail, next, queuedKeys, matchingDownloads);
  };

  const toggleEpisode = (key: string) => {
    episodeSelectionEdited.current = true;
    if (queuedKeys.has(key)) return; // already lined up — nothing to select
    setEpSel((cur) => {
      const next = new Set(cur ?? []);
      next.has(key) ? next.delete(key) : next.add(key);
      persistEpisodeChoice(next);
      return next;
    });
  };

  // Replaces the whole selection — the master checkbox, "Only missing" and
  // "Deselect all" all go through here so each one is remembered the same way.
  const applyEpisodeSelection = (next: Set<string>) => {
    episodeSelectionEdited.current = true;
    setEpSel(next);
    persistEpisodeChoice(next);
  };

  // Shift+click on a checkbox extends from the last ticked one, like a file
  // manager: every episode in between takes the state the clicked one gets.
  const selectAnchor = useRef<string | null>(null);
  const checkEpisode = (key: string, range: boolean) => {
    const anchor = selectAnchor.current;
    selectAnchor.current = key;
    const from = anchor ? allEpKeys.indexOf(anchor) : -1;
    const to = allEpKeys.indexOf(key);
    if (!range || from < 0 || to < 0 || from === to) {
      toggleEpisode(key);
      return;
    }
    const [lo, hi] = from < to ? [from, to] : [to, from];
    episodeSelectionEdited.current = true;
    setEpSel((cur) => {
      const next = new Set(cur ?? []);
      const turnOn = !next.has(key);
      for (const k of allEpKeys.slice(lo, hi + 1)) {
        if (queuedKeys.has(k)) continue;
        turnOn ? next.add(k) : next.delete(k);
      }
      persistEpisodeChoice(next);
      return next;
    });
  };

  const toggleSeason = (season: number) =>
    setEpSel((cur) => {
      episodeSelectionEdited.current = true;
      const next = new Set(cur ?? []);
      const eps = (detail?.seasons?.find((s) => s.number === season)?.episodes ?? []).filter(
        (e) => !queuedKeys.has(epKey(e.season, e.episode)),
      );
      const allOn = eps.length > 0 && eps.every((e) => next.has(epKey(e.season, e.episode)));
      eps.forEach((e) => (allOn ? next.delete(epKey(e.season, e.episode)) : next.add(epKey(e.season, e.episode))));
      persistEpisodeChoice(next);
      return next;
    });

  const toggleSeasonOpen = (season: number) =>
    setOpenSeasons((cur) => {
      const next = new Set(cur);
      next.has(season) ? next.delete(season) : next.add(season);
      return next;
    });

  const isSerial = !!detail?.seasons && detail.seasons.length > 0;
  const followed = watches.find((w) => w.id === detail?.id);
  const selectedCount = isSerial ? epSel?.size ?? 0 : 1;
  const queuedCount = useMemo(() => allEpKeys.filter((k) => queuedKeys.has(k)).length, [allEpKeys, queuedKeys]);
  // Everything this card could add is already lined up — in the queue, or on
  // disk. The engine skips what the state file records as complete, so a
  // "Download" armed over already-downloaded files would start a job that
  // finishes instantly having done nothing. The button stops offering to start
  // anything and points at the page holding the answer to "where is it then?".
  const nothingLeft = isSerial
    ? nothingLeftToQueue(allEpKeys, matchingDownloads, queuedKeys)
    : coverage.whole || coverage.refs.size > 0 || matchingDownloads.size > 0;
  // Which of the two it is, so the button can say the true one.
  const queuedSomething = isSerial ? queuedCount > 0 : coverage.whole || coverage.refs.size > 0;

  // The queue shares a page with the files it produces.
  const openQueue = () => pushRoute({ page: "library" });

  // Where the poster's play button goes: the first unwatched episode of a serial
  // (falling back to the very first), or the movie itself.
  const resumeAt = useMemo(() => {
    if (!detail?.seasons?.length) return {};
    const eps = detail.seasons.flatMap((s) => s.episodes);
    const next = eps.find((e) => !e.watched) || eps[0];
    return next ? { season: next.season, episode: next.episode } : {};
  }, [detail]);

  const localFileFor = (season?: number, episode?: number): DownloadedEpisode | null => {
    if (season != null && episode != null) {
      const k = epKey(season, episode);
      const hit = matchingDownloads.get(k) || downloaded.get(k);
      return hit && hit.exists && hit.path ? hit : null;
    }
    for (const f of matchingDownloads.values()) {
      if (f.exists && f.path) return f;
    }
    for (const f of downloaded.values()) {
      if (f.exists && f.path) return f;
    }
    return null;
  };

  const resumeLocal = localFileFor(resumeAt.season, resumeAt.episode);
  const playingLocal = playing ? localFileFor(playing.season, playing.episode) : null;

  const openLocalFile = async (path: string) => {
    try {
      await api.openPath(path);
    } catch (e: any) {
      toast(e.message || t("Could not open"), "error");
    }
  };

  const openBookmarksMenu = async () => {
    const next = !bmOpen;
    setBmOpen(next);
    if (!next || typeof api.itemBookmarks !== "function") return;
    setBmLoading(true);
    try {
      const res = await api.itemBookmarks(id);
      setBmFolders(res.folders || []);
      setBmMembers(new Set(res.memberIds || []));
    } catch (e: any) {
      if (!isNavigationAbort(e)) toast(e.message || t("Failed to load bookmarks"), "error");
    } finally {
      setBmLoading(false);
    }
  };

  const toggleBookmarkFolder = async (folder: DiscoverBookmark) => {
    if (bmBusyFolder || typeof api.toggleBookmark !== "function") return;
    setBmBusyFolder(folder.id);
    try {
      const res = await api.toggleBookmark(id, folder.id);
      setBmMembers((cur) => {
        const next = new Set(cur);
        if (res.exists) next.add(folder.id);
        else next.delete(folder.id);
        return next;
      });
      toast(
        res.exists
          ? t("Added to “{folder}”", { folder: folder.title })
          : t("Removed from “{folder}”", { folder: folder.title }),
        "success",
      );
      invalidateFeedCache("bookmarks-");
    } catch (e: any) {
      toast(e.message || t("Failed to update bookmark"), "error");
    } finally {
      setBmBusyFolder(null);
    }
  };

  const toggleWatched = async (seasonNum: number, episodeNum = 0) => {
    if (!detail || watchBusyKey || typeof api.toggleWatched !== "function") return;
    const busyId = `${seasonNum}:${episodeNum}`;
    setWatchBusyKey(busyId);
    try {
      const res = await api.toggleWatched(detail.id, seasonNum, episodeNum);
      setDetail((cur) => {
        if (!cur || !cur.seasons) return cur;
        return {
          ...cur,
          seasons: cur.seasons.map((s) => {
            if (s.number !== seasonNum) return s;
            return {
              ...s,
              episodes: s.episodes.map((ep) =>
                episodeNum === 0 || ep.episode === episodeNum ? { ...ep, watched: res.watched } : ep,
              ),
            };
          }),
        };
      });
      toast(
        res.watched ? t("Marked as watched") : t("Marked as unwatched"),
        "info",
      );
      invalidateItemCache(detail.id);
      invalidateFeedCache("watching:");
      invalidateFeedCache("history:");
    } catch (e: any) {
      toast(e.message || t("Failed to update watch status"), "error");
    } finally {
      setWatchBusyKey(null);
    }
  };

  const start = async () => {
    if (!detail) return;
    if (!ffmpeg.ffmpegFound) {
      toast(t("ffmpeg not found — install it to download"), "error");
      return;
    }
    // Nothing here that isn't already downloading. The button shows the queue in
    // that state, so this only catches a click that raced the job list.
    if (nothingLeft) {
      openQueue();
      return;
    }
    if (isSerial && (!epSel || epSel.size === 0)) {
      toast(t("Select at least one episode"), "error");
      return;
    }
    const chosenAudios = detail.audios.filter((a) => audioSel.has(a.label));
    if (needsAudio) {
      toast(t("Select at least one voiceover"), "error");
      return;
    }
    // Keep the picker selection explicit even when all listed tracks are
    // checked: the catalog can omit extra HLS tracks such as commentary.
    const audioSpecs = chosenAudios.length ? audioSelectionSpecs(chosenAudios) : undefined;

    // Remember this voiceover choice for the next title/season. Stored by studio
    // identity, the same thing the specs above match on — remembering the whole
    // label made the next title claim the voiceover was unavailable whenever
    // kino.pub filed the same studio under a different type.
    if (!usesSeasonAudio) writeAudioPref(id, chosenAudios.map(audioIdentity));
    const seedTitles = Object.fromEntries(
      (detail.seasons || []).flatMap((s) => s.episodes.map((e) => [epKey(e.season, e.episode), e.title])),
    );
    setStarting(true);
    try {
      const request = {
        url: detail.itemUrl,
        outputPath: settings.outputPath,
        quality,
        container: settings.container,
        proxy: settings.proxy,
        seasons: "",
        episodes: "",
        // Belt and braces: the selection is already free of queued episodes, but
        // never let one through even if the pruning above lost a race.
        episodeKeys: isSerial && epSel ? [...epSel].filter((k) => !queuedKeys.has(k)) : undefined,
        audio: "",
        audioSpecs,
        audioMenu: false,
        force: false,
        dryRun: false,
        ffmpegArgs: "",
        ffmpegPath: "",
        userAgent: "",
        verbosity: settings.verbosity,
        seedTitle: detail.title,
        seedPoster: detail.poster,
        seedTitles,
      };
      if (usesSeasonAudio) {
        for (const group of seasonGroups) {
          const keys = group.episodeKeys.filter((key) => epSel?.has(key) && !queuedKeys.has(key));
          if (!keys.length) continue;
          await api.startJob({ ...request, seasons: String(group.number), episodeKeys: keys,
            audioSpecs: audioSelectionSpecs(chosenSeasonAudios(group, seasonAudioSel)) });
          rememberSeasonAudio(id, group, seasonAudioSel);
          setEpSel((cur) => cur ? new Set([...cur].filter((key) => !keys.includes(key))) : cur);
        }
      } else {
        await api.startJob(request);
      }
      // No local "just queued" flag: the job list is the truth, and it flips the
      // button to "In the queue" as soon as the new job lands in it.
      toast(t("Added to the queue"), "success");
    } catch (e: any) {
      toast(t(e.message) || t("Failed to start"), "error");
    } finally {
      setStarting(false);
    }
  };

  // Download a single specific episode directly from its row button (via RAM -> disk).
  const downloadSingleEpisode = async (ep: { season: number; episode: number; title: string }) => {
    if (!detail || downloadingEpKey) return;
    if (!ffmpeg.ffmpegFound) {
      toast(t("ffmpeg not found — install it to download"), "error");
      return;
    }
    const key = epKey(ep.season, ep.episode);
    if (queuedKeys.has(key)) {
      openQueue();
      return;
    }
    let chosenAudios = detail.audios.filter((a) => audioSel.has(a.label));
    if (usesSeasonAudio) {
      const group = seasonGroups.find((g) => g.number === ep.season);
      chosenAudios = group ? chosenSeasonAudios(group, seasonAudioSel) : [];
      if (chosenAudios.length === 0 && group && group.audios.length === 1) {
        chosenAudios = group.audios;
      }
      if (chosenAudios.length === 0 && group && group.audios.length > 0) {
        // Ensure this season is visible in the voiceover picker above, then scroll to it.
        if (!epSel?.has(key)) {
          episodeSelectionEdited.current = true;
          setEpSel((cur) => {
            const next = new Set(cur ?? []);
            next.add(key);
            return next;
          });
        }
        toast(`Выберите озвучку выше, чтобы скачать ${key}`, "info");
        window.setTimeout(jumpToAudioPicker, 40);
        return;
      }
      if (group && chosenAudios.length > 0) {
        rememberSeasonAudio(id, group, { ...seasonAudioSel, [ep.season]: new Set(chosenAudios.map((a) => a.label)) });
      }
    } else {
      if (chosenAudios.length === 0 && detail.audios.length === 1) {
        chosenAudios = detail.audios;
      }
      if (chosenAudios.length === 0 && detail.audios.length > 0) {
        toast(`Выберите озвучку выше, чтобы скачать ${key}`, "info");
        jumpToAudioPicker();
        return;
      }
      if (chosenAudios.length > 0) writeAudioPref(id, chosenAudios.map(audioIdentity));
    }

    const audioSpecs = chosenAudios.length ? audioSelectionSpecs(chosenAudios) : undefined;
    const seedTitles = Object.fromEntries(
      (detail.seasons || []).flatMap((s) => s.episodes.map((e) => [epKey(e.season, e.episode), e.title])),
    );
    setDownloadingEpKey(key);
    try {
      await api.startJob({
        url: detail.itemUrl,
        outputPath: settings.outputPath,
        workDir: settings.workDir || "",
        quality,
        container: settings.container,
        proxy: settings.proxy,
        seasons: String(ep.season),
        episodes: String(ep.episode),
        episodeKeys: [key],
        audio: "",
        audioSpecs,
        audioMenu: false,
        force: false,
        dryRun: false,
        ffmpegArgs: "",
        ffmpegPath: "",
        userAgent: "",
        verbosity: settings.verbosity,
        seedTitle: detail.title,
        seedPoster: detail.poster,
        seedTitles,
      });
      toast(
        `Серия ${key} добавлена в очередь${settings.ramBuffer !== false ? " (RAM → диск)" : ""}`,
        "success",
      );
    } catch (e: any) {
      toast(t(e.message) || t("Failed to start"), "error");
    } finally {
      setDownloadingEpKey(null);
    }
  };

  const followSeasons = (): number[] => {
    const all = (detail?.seasons || []).map((s) => s.number);
    const picked = new Set(
      (detail?.seasons || [])
        .filter((s) => s.episodes.some((e) => epSel?.has(epKey(e.season, e.episode))))
        .map((s) => s.number),
    );
    if (picked.size === 0 || picked.size === all.length) return [];
    return [...picked];
  };

  const toggleFollow = async () => {
    if (!detail) return;
    setFollowing(true);
    try {
      if (followed) {
        await api.unfollowSeries(followed.id);
        toast(t("No longer following {title}", { title: detail.title }), "info");
        return;
      }
      if (!ffmpeg.ffmpegFound) {
        toast(t("ffmpeg not found — install it to download"), "error");
        return;
      }
      let followAudioSpecs = undefined;
      if (usesSeasonAudio) {
        const seasons = followSeasons();
        const targetGroups = seasons.length
          ? seasonGroups.filter((g) => seasons.includes(g.number))
          : seasonGroups;
        const latest = targetGroups[targetGroups.length - 1] || seasonGroups[seasonGroups.length - 1];
        if (latest) {
          const picked = chosenSeasonAudios(latest, seasonAudioSel);
          if (picked.length > 0) followAudioSpecs = audioSelectionSpecs(picked);
        }
      } else {
        const chosenAudios = detail.audios.filter((a) => audioSel.has(a.label));
        if (chosenAudios.length > 0) followAudioSpecs = audioSelectionSpecs(chosenAudios);
      }
      const w = await api.followSeries({
        url: detail.itemUrl,
        outputPath: settings.outputPath,
        workDir: settings.workDir,
        quality,
        container: settings.container,
        proxy: settings.proxy,
        seasons: "",
        episodes: "",
        audio: "",
        audioSpecs: followAudioSpecs,
        audioMenu: false,
        force: false,
        dryRun: false,
        ffmpegArgs: "",
        ffmpegPath: "",
        userAgent: "",
        verbosity: settings.verbosity,
        seedTitle: detail.title,
        seedPoster: detail.poster,
        watchSeasons: followSeasons(),
      });
      const queued = w.lastQueued?.length ?? 0;
      toast(
        queued > 0
          ? t("Following — {n} episodes queued", { n: queued })
          : t("Following — new episodes will be downloaded automatically"),
        "success",
      );
    } catch (e: any) {
      toast(t(e.message) || t("Failed to start"), "error");
    } finally {
      setFollowing(false);
    }
  };

  // Palette extracted from the open title's artwork.
  useEffect(() => {
    const posterSrc = detail?.widePoster || detail?.poster;
    if (!posterSrc || readPrefs().accentColor !== "adaptive") return;
    let alive = true;
    void extractPosterSwatch(imgURL(posterSrc)).then((sw) => {
      if (alive) applyPalette(sw.accent, sw.ambient);
    });
    return () => {
      alive = false;
      applyPresetAccent(readPrefs().accentColor);
    };
  }, [detail?.id, detail?.poster, detail?.widePoster]);

  const handleToggleWatchlist = async () => {
    if (!detail || watchlistBusy || typeof api.toggleWatchlist !== "function") return;
    setWatchlistBusy(true);
    try {
      const res = await api.toggleWatchlist(detail.id);
      const next = res.watching !== undefined ? res.watching : !inWatchlist;
      setInWatchlist(next);
      toast(next ? "Добавлено в «Я смотрю»" : "Удалено из «Я смотрю»", "info");
      invalidateFeedCache("watching:");
    } catch (e: any) {
      toast(e?.message || "Не удалось обновить «Я смотрю»", "error");
    } finally {
      setWatchlistBusy(false);
    }
  };

  const handleVote = async (like: 1 | 0) => {
    if (!detail || voteBusy || typeof api.voteItem !== "function") return;
    setVoteBusy(true);
    try {
      await api.voteItem(detail.id, like);
      setVoteState(like);
      toast(like === 1 ? "Оценка «Нравится» сохранена" : "Оценка «Не нравится» сохранена", "success");
    } catch (e: any) {
      toast(e?.message || "Не удалось отправить оценку", "error");
    } finally {
      setVoteBusy(false);
    }
  };

  const handleToggleTrailer = async () => {
    if (!detail || trailerLoading || typeof api.discoverTrailer !== "function") return;
    if (trailerUrl) {
      setTrailerUrl("");
      return;
    }
    setTrailerLoading(true);
    try {
      const res = await api.discoverTrailer(detail.id, detail.trailerId || "");
      const src = res.playUrl || res.url;
      if (src) setTrailerUrl(src);
      else toast("Трейлер не найден для этого тайтла", "info");
    } catch (e: any) {
      toast(e?.message || "Трейлер недоступен", "error");
    } finally {
      setTrailerLoading(false);
    }
  };

  const handleToggleComments = async () => {
    if (!detail) return;
    const next = !commentsOpen;
    setCommentsOpen(next);
    if (!next || comments.length > 0 || typeof api.discoverComments !== "function") return;
    setCommentsLoading(true);
    try {
      const res = await api.discoverComments(detail.id);
      setComments(res.items || []);
    } catch {
      /* ignore */
    } finally {
      setCommentsLoading(false);
    }
  };

  const openPerson = async (name: string, role: "actor" | "director") => {
    const clean = name.trim();
    if (!clean || typeof api.discoverPerson !== "function") return;
    setPersonView({ name: clean, role, items: [], loading: true });
    try {
      const res = await api.discoverPerson(role, clean);
      setPersonView({ name: clean, role, items: res.items || [], loading: false });
    } catch {
      setPersonView({ name: clean, role, items: [], loading: false });
    }
  };

  const plot = detail?.plot || "";
  const plotLong = plot.length > PLOT_CLAMP_CHARS;
  const topQuality = detail?.qualities?.[0];
  const formatQualityBadge = (q: string) => (q === "2160p" ? "4K UHD" : q);
  const formatQualityOption = (q: string) => (q === "2160p" ? "4K UHD (2160p)" : q);
  const resumeTag =
    isSerial && resumeAt.season != null && resumeAt.episode != null
      ? `S${resumeAt.season}E${resumeAt.episode}`
      : "";
  const outputFolderShort = (settings.outputPath || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || settings.outputPath;

  return (
    <>
    <Modal open onClose={onClose} wide bare title={detail?.title || (loading ? t("Loading…") : t("Title"))}>
      {/* The card is a fixed-height column: the hero and the download bar stay
          put while only the middle section scrolls. Combined with the modal's
          body-scroll lock, nothing behind the card moves while it's open. */}
      <div className="relative flex max-h-[calc(100vh-2rem)] flex-col sm:max-h-[calc(100vh-4rem)]">
        <button
          type="button"
          onClick={onClose}
          title={t("Close")}
          aria-label={t("Close")}
          className="absolute right-3 top-3 z-40 grid h-9 w-9 place-items-center rounded-full border border-white/10 bg-ink-950/75 text-slate-200 backdrop-blur-sm transition hover:bg-ink-950 hover:text-pure"
        >
          <X className="h-4 w-4" />
        </button>

        {loading ? (
          <div className="flex h-64 items-center justify-center text-slate-400">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        ) : error ? (
          <p className="px-6 py-16 text-center text-sm text-ember-400">{error}</p>
        ) : detail ? (
          <>
            {/* ── Hero ─────────────────── */}
            <div className="relative z-20 shrink-0 border-b border-white/8 bg-ink-950/35">
              {/* Full-bleed blurred backdrop from widePoster/poster */}
              <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
                {(detail.widePoster || detail.poster) && (
                  <img
                    src={imgURL(detail.widePoster || detail.poster)}
                    alt=""
                    className="h-full w-full scale-110 object-cover opacity-35 blur-2xl"
                    onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = "none")}
                  />
                )}
                <div className="absolute inset-0 bg-linear-to-br from-[#06080C]/75 via-[#0B0E14]/84 to-[#0B0E14]/96" />
              </div>

              <div className="relative flex gap-4 p-5 sm:gap-6 sm:p-6">
                <div className="group relative shrink-0">
                  <PosterImage
                    url={detail.poster}
                    alt={detail.title}
                    className="h-42 w-28 rounded-xl shadow-2xl ring-1 ring-white/15 sm:h-56 sm:w-38"
                  />
                  <button
                    onClick={() => setPlaying(resumeAt)}
                    title={t("Watch")}
                    className="absolute inset-0 grid place-items-center rounded-xl bg-ink-950/55 opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <span className="grid h-12 w-12 place-items-center rounded-full bg-pure text-ink-950 shadow-2xl">
                      <Play className="h-5 w-5 fill-current" />
                    </span>
                  </button>
                </div>

                <div className="min-w-0 flex-1 space-y-2.5 pr-8">
                  <div>
                    <h2 className="wrap-break-word text-xl font-bold leading-tight text-slate-100 sm:text-2xl">{detail.title}</h2>
                    {detail.originalTitle && (
                      <p className="mt-1 truncate text-sm text-slate-400" title={detail.originalTitle}>
                        {detail.originalTitle}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {detail.year > 0 && (
                      <Tag icon={<CalendarDays className="h-3 w-3" />}>{detail.year}</Tag>
                    )}
                    <Tag icon={<MonitorPlay className="h-3 w-3" />}>
                      {detail.isSerial ? t("TV series") : t("Movie")}
                    </Tag>
                    {isSerial && detail.episodeCount > 0 && (
                      <Tag icon={<Layers className="h-3 w-3" />}>
                        {t("Episodes ({n})", { n: detail.episodeCount })}
                      </Tag>
                    )}
                    {detail.durationMin ? (
                      <Tag icon={<Clock className="h-3 w-3" />}>
                        {detail.durationMin} {t("min")}
                      </Tag>
                    ) : null}
                    {topQuality && <Tag quality>{t("up to {q}", { q: formatQualityBadge(topQuality) })}</Tag>}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <Ratings item={detail} />
                    {detail.genres && detail.genres.length > 0 && (
                      <p className="text-xs font-medium text-slate-300/80">{detail.genres.join(" · ")}</p>
                    )}
                  </div>

                  {downloaded.size > 0 && (
                    <p className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/25 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-300">
                      <HardDrive className="h-3 w-3" />
                      {isSerial
                        ? t("{n} of {m} downloaded", { n: downloaded.size, m: allEpKeys.length })
                        : t("Downloaded")}
                    </p>
                  )}

                  {/* Cohesive Hero Action Row: Primary Watch CTA + Bookmarks + Watchlist + Trailer + Vote */}
                  <div className="flex flex-wrap items-center gap-2 pt-1.5">
                    <button
                      type="button"
                      onClick={() => setPlaying(resumeAt)}
                      className="inline-flex items-center gap-2 rounded-full bg-pure px-4 py-2 text-xs font-bold text-ink-950 shadow-[0_6px_22px_rgba(255,255,255,0.18)] transition hover:bg-white/90 active:scale-[0.98]"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      <span>{t("Watch")}</span>
                      {resumeTag && (
                        <span className="kw-num rounded-full bg-ink-950/12 px-1.5 py-0.5 text-[10px] font-bold text-ink-950/80">
                          {resumeTag}
                        </span>
                      )}
                    </button>

                    <div className="relative">
                      <button
                        type="button"
                        className={clsx(
                          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition",
                          bmMembers.size > 0
                            ? "border-gold-400/45 bg-gold-500/15 text-gold-200 hover:bg-gold-500/20"
                            : "border-white/12 bg-white/6 text-slate-200 hover:bg-white/12 hover:text-pure",
                        )}
                        onClick={() => void openBookmarksMenu()}
                        title={t("Bookmarks")}
                      >
                        {bmMembers.size > 0 ? <BookmarkCheck className="h-3.5 w-3.5" /> : <Bookmark className="h-3.5 w-3.5" />}
                        {bmMembers.size > 0 ? t("Bookmarked ({n})", { n: bmMembers.size }) : t("Bookmark")}
                      </button>
                      {bmOpen && (
                        <div className="absolute left-0 top-full z-40 mt-2 w-60 rounded-xl border border-white/12 bg-ink-850/95 p-2 shadow-2xl backdrop-blur-xl">
                          <div className="mb-1 flex items-center justify-between px-2 py-1">
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                              {t("Bookmark folders")}
                            </span>
                            <button
                              type="button"
                              onClick={() => setBmOpen(false)}
                              className="rounded-sm p-0.5 text-slate-500 hover:text-slate-200"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          {bmLoading ? (
                            <div className="flex items-center justify-center py-4 text-slate-400">
                              <Loader2 className="h-4 w-4 animate-spin" />
                            </div>
                          ) : bmFolders.length === 0 ? (
                            <p className="px-2 py-3 text-xs text-slate-500">{t("No bookmark folders yet.")}</p>
                          ) : (
                            <div className="max-h-52 space-y-0.5 overflow-y-auto">
                              {bmFolders.map((f) => {
                                const inFolder = bmMembers.has(f.id);
                                const busy = bmBusyFolder === f.id;
                                return (
                                  <button
                                    key={f.id}
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void toggleBookmarkFolder(f)}
                                    className={clsx(
                                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition",
                                      inFolder
                                        ? "bg-gold-500/15 text-gold-200 hover:bg-gold-500/20"
                                        : "text-slate-300 hover:bg-white/6",
                                    )}
                                  >
                                    <span
                                      className={clsx(
                                        "grid h-4 w-4 shrink-0 place-items-center rounded-sm border",
                                        inFolder ? "border-gold-500 bg-gold-500 text-ink-950" : "border-white/25",
                                      )}
                                    >
                                      {busy ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : inFolder ? (
                                        <Check className="h-3 w-3" strokeWidth={3} />
                                      ) : null}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate">{f.title}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {typeof api.toggleWatchlist === "function" && (
                      <button
                        type="button"
                        disabled={watchlistBusy}
                        onClick={() => void handleToggleWatchlist()}
                        className={clsx(
                          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition",
                          inWatchlist
                            ? "border-gold-400/45 bg-gold-400/15 text-gold-200"
                            : "border-white/12 bg-white/6 text-slate-200 hover:bg-white/12 hover:text-pure",
                        )}
                      >
                        {inWatchlist ? <BellRing className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
                        {inWatchlist ? "В «Я смотрю»" : "Я смотрю"}
                      </button>
                    )}

                    {typeof api.discoverTrailer === "function" && (
                      <button
                        type="button"
                        disabled={trailerLoading}
                        onClick={() => void handleToggleTrailer()}
                        className={clsx(
                          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition",
                          trailerUrl
                            ? "border-gold-400/45 bg-gold-400/15 text-gold-200"
                            : "border-white/12 bg-white/6 text-slate-200 hover:bg-white/12 hover:text-pure",
                        )}
                      >
                        {trailerLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Film className="h-3.5 w-3.5" />}
                        {trailerUrl ? "Скрыть трейлер" : "Трейлер"}
                      </button>
                    )}

                    {typeof api.resolveSources === "function" && (
                      <button
                        type="button"
                        onClick={() =>
                          setExtraTarget({
                            title: detail.title,
                            originalTitle: detail.originalTitle,
                            year: detail.year,
                            imdbId: detail.imdbId,
                            kinopoiskId: detail.kinopoiskId,
                            poster: detail.poster,
                            isSerial,
                            season: resumeAt.season,
                            episode: resumeAt.episode,
                            seasons: detail.seasons?.map((s) => ({
                              number: s.number,
                              episodes: s.episodes.map((e) => ({ episode: e.episode, title: e.title })),
                            })),
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/6 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-gold-400/45 hover:bg-white/12 hover:text-pure"
                        title={t("Extra servers")}
                      >
                        <Server className="h-3.5 w-3.5" />
                        {t("Extra servers")}
                      </button>
                    )}

                    {typeof api.voteItem === "function" && (
                      <div className="inline-flex items-center overflow-hidden rounded-full border border-white/12 bg-white/5">
                        <button
                          type="button"
                          disabled={voteBusy}
                          onClick={() => void handleVote(1)}
                          title="Нравится (v1/items/vote)"
                          className={clsx(
                            "flex items-center gap-1 px-2.5 py-1.5 text-xs transition",
                            voteState === 1 ? "bg-emerald-500/25 text-emerald-300" : "text-slate-300 hover:bg-white/10",
                          )}
                        >
                          <ThumbsUp className="h-3.5 w-3.5" />
                        </button>
                        <span className="h-3.5 w-px bg-white/10" />
                        <button
                          type="button"
                          disabled={voteBusy}
                          onClick={() => void handleVote(0)}
                          title="Не нравится (v1/items/vote)"
                          className={clsx(
                            "flex items-center gap-1 px-2.5 py-1.5 text-xs transition",
                            voteState === 0 ? "bg-ember-500/25 text-ember-300" : "text-slate-300 hover:bg-white/10",
                          )}
                        >
                          <ThumbsDown className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* ── Scrolling body ─────────────────────────────────────── */}
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
              {/* Inline trailer */}
              {trailerUrl && (
                <div className="relative overflow-hidden rounded-2xl border border-white/15 bg-black shadow-2xl">
                  <video
                    src={trailerUrl}
                    controls
                    autoPlay
                    playsInline
                    className="aspect-video max-h-[340px] w-full bg-black"
                  />
                  <button
                    type="button"
                    onClick={() => setTrailerUrl("")}
                    className="absolute right-2.5 top-2.5 flex h-8 w-8 items-center justify-center rounded-full bg-black/75 text-slate-200 hover:bg-black hover:text-pure"
                    title="Закрыть трейлер"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}

              {/* Person filmography panel (actor / director click) */}
              {personView && (
                <div className="rounded-2xl border border-gold-400/30 bg-white/4 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-pure">
                      <User className="h-4 w-4 text-gold-400" />
                      <span>
                        {personView.role === "director" ? "Режиссёр" : "Актёр"}: {personView.name}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPersonView(null)}
                      className="rounded-full p-1 text-slate-400 hover:bg-white/10 hover:text-pure"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                  {personView.loading ? (
                    <div className="flex items-center gap-2 py-3 text-xs text-slate-400">
                      <Loader2 className="h-4 w-4 animate-spin" /> Поиск фильмографии…
                    </div>
                  ) : personView.items.length === 0 ? (
                    <p className="text-xs text-slate-400">Другие работы не найдены.</p>
                  ) : (
                    <div className="flex gap-3 overflow-x-auto pb-1">
                      {personView.items.slice(0, 14).map((it) => (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => {
                            setPersonView(null);
                            onPick(it);
                          }}
                          className="group w-24 shrink-0 text-left"
                        >
                          <img
                            src={imgURL(it.poster)}
                            alt={it.title}
                            loading="lazy"
                            className="h-36 w-24 rounded-xl border border-white/10 object-cover transition group-hover:scale-[1.04] group-hover:border-gold-400/50"
                          />
                          <p className="mt-1 truncate text-xs font-medium text-slate-200">{it.title}</p>
                          {it.year > 0 && <p className="text-[10px] text-slate-500">{it.year}</p>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {(plot || detail.director || detail.cast || detail.countries?.length) && (
                <section className="space-y-3">
                  {plot && (
                    <div>
                      <p
                        className={clsx(
                          "text-sm leading-relaxed text-slate-300",
                          plotLong && !plotOpen && "line-clamp-4",
                        )}
                      >
                        {plot}
                      </p>
                      {plotLong && (
                        <button
                          onClick={() => setPlotOpen((v) => !v)}
                          className="mt-1 text-xs font-semibold text-gold-300 transition hover:text-gold-200"
                        >
                          {plotOpen ? t("Show less") : t("Show more")}
                        </button>
                      )}
                    </div>
                  )}
                  {(detail.director || detail.cast || detail.countries?.length) && (
                    <div className="space-y-2">
                      {detail.countries && detail.countries.length > 0 && (
                        <MetaRow label={t("Country")} value={detail.countries.join(", ")} />
                      )}
                      {detail.director && (
                        <div className="flex items-start gap-3 text-xs leading-relaxed">
                          <span className="w-20 shrink-0 pt-1 font-medium text-slate-500">{t("Director")}</span>
                          <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                            {detail.director.split(",").map((d) => d.trim()).filter(Boolean).map((name) => (
                              <button
                                key={name}
                                type="button"
                                onClick={() => void openPerson(name, "director")}
                                className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-xs text-slate-200 transition hover:border-gold-400/50 hover:bg-white/12 hover:text-pure"
                              >
                                {name}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {detail.cast && (
                        <div className="flex items-start gap-3 text-xs leading-relaxed">
                          <span className="w-20 shrink-0 pt-1 font-medium text-slate-500">{t("Cast")}</span>
                          <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                            {detail.cast.split(",").map((a) => a.trim()).filter(Boolean).slice(0, 14).map((name) => (
                              <button
                                key={name}
                                type="button"
                                onClick={() => void openPerson(name, "actor")}
                                className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/4 px-2.5 py-0.5 text-xs text-slate-300 transition hover:border-gold-400/50 hover:bg-white/11 hover:text-pure"
                              >
                                <span className="grid h-4 w-4 place-items-center rounded-full bg-gold-400/20 text-[9px] font-bold text-gold-200">
                                  {name[0]?.toUpperCase()}
                                </span>
                                {name}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}

              {/* Озвучки */}
              {(!usesSeasonAudio || !!epSel?.size) && (
              <div
                ref={audioSectionRef}
                className={clsx(
                  "rounded-2xl transition-all duration-300",
                  audioHighlight && "p-2.5 -m-2.5 ring-2 ring-gold-400/75 bg-gold-500/6",
                )}
              >
              <Section
                icon={<Mic2 className="h-4 w-4" />}
                title={t("Voiceover")}
                hint={
                  usesSeasonAudio ? undefined : allAudioOn
                    ? t("(all selected)")
                    : audioSel.size === 0
                      ? t("(none)")
                      : t("({n} selected)", { n: audioSel.size })
                }
                action={
                  !usesSeasonAudio && detail.audios.length > 1 && (
                    <button onClick={toggleAllAudio} className="text-gold-300 transition hover:text-gold-200">
                      {allAudioOn ? t("Deselect all") : t("Select all")}
                    </button>
                  )
                }
              >
                {!usesSeasonAudio && audioPrefMissing && detail.audios.length > 0 && (
                  <p className="mb-2 text-xs text-gold-300/90">
                    {t("Your last voiceover isn't available here — pick another.")}
                  </p>
                )}
                {usesSeasonAudio ? (
                  <SeasonAudioPicker groups={seasonGroups} selected={seasonAudioSel} episodes={epSel || new Set()} onToggle={toggleSeasonAudio} />
                ) : detail.audios.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    {t("Voiceover list appears after sign-in / for available titles.")}
                  </p>
                ) : (
                  <div className={!isSerial ? "rounded-xl border border-white/8 bg-ink-900/30 p-2" : undefined}>
                    <AudioPicker compact={!isSerial} audios={detail.audios} selected={audioSel} onToggle={toggleAudio} />
                  </div>
                )}
              </Section>
              </div>
              )}

              {/* Episodes (serials) */}
              {isSerial && epSel && (
                <Section
                  icon={<Layers className="h-4 w-4" />}
                  title={t("Episodes")}
                  hint={t("{n} of {m} selected", { n: epSel.size, m: allEpKeys.length - queuedCount })}
                >
                  {(() => {
                    const selectableKeys = allEpKeys.filter((k) => !queuedKeys.has(k));
                    const allOn = selectableKeys.length > 0 && selectableKeys.every((k) => epSel.has(k));
                    const someOn = !allOn && selectableKeys.some((k) => epSel.has(k));
                    return (
                      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 pl-[13px] pr-1 text-xs">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={allOn ? true : someOn ? "mixed" : false}
                          disabled={selectableKeys.length === 0}
                          onClick={() => applyEpisodeSelection(allOn ? new Set() : new Set(selectableKeys))}
                          className="group/all -my-1 -ml-1 flex items-center gap-2.5 rounded-lg py-1 pl-1 pr-2 font-medium text-slate-300 transition hover:bg-white/4 hover:text-slate-100 disabled:opacity-40"
                        >
                          <span
                            aria-hidden
                            className={clsx(
                              "grid h-[18px] w-[18px] shrink-0 place-items-center rounded-md border transition",
                              allOn
                                ? "border-gold-500 bg-gold-500"
                                : someOn
                                  ? "border-gold-500 bg-gold-500/30"
                                  : "border-white/25 group-hover/all:border-white/50",
                            )}
                          >
                            {allOn && <Check className="h-3 w-3 text-ink-950" strokeWidth={3} />}
                            {someOn && <span className="h-[2px] w-2 rounded-sm bg-gold-300" />}
                          </span>
                          {allOn ? t("Deselect all") : t("Select all")}
                        </button>
                        <span className="ml-auto flex items-center gap-3">
                          {downloaded.size > 0 && (
                            <button
                              type="button"
                              className="text-slate-400 transition hover:text-sky-300"
                              title={t("Select episodes missing the selected quality or voiceover")}
                              onClick={() =>
                                applyEpisodeSelection(
                                  new Set(allEpKeys.filter((k) => !matchingDownloads.has(k) && !queuedKeys.has(k))),
                                )
                              }
                            >
                              {t("Only missing")}
                            </button>
                          )}
                          {someOn && (
                            <button
                              type="button"
                              className="text-slate-400 transition hover:text-gold-300"
                              onClick={() => applyEpisodeSelection(new Set())}
                            >
                              {t("Deselect all")}
                            </button>
                          )}
                        </span>
                      </div>
                    );
                  })()}
                  <p className="mb-2 pl-[13px] text-[11px] text-slate-500">
                    {t("Click an episode to play it · tick the box to pick it for batch download (Shift — a range, Ctrl+click on a row — toggle)")}
                  </p>
                  {!needsAudio && downloaded.size > 0 && matchingDownloads.size !== downloaded.size && (
                    <p className="mb-2 text-xs text-slate-400">
                      {t("{n} of {m} downloaded episodes match the selected quality and voiceover", {
                        n: matchingDownloads.size, m: downloaded.size,
                      })}
                    </p>
                  )}
                  <div className="space-y-2">
                    {detail.seasons!.map((s) => {
                      const open = openSeasons.has(s.number);
                      const total = s.episodes.length;
                      const watched = s.episodes.filter((e) => e.watched).length;
                      const dled = s.episodes.filter((e) => downloaded.has(epKey(e.season, e.episode))).length;
                      const qd = s.episodes.filter((e) => queuedKeys.has(epKey(e.season, e.episode))).length;
                      // Episodes already in the queue can't be picked, so they are
                      // not part of "all of this season" either.
                      const selectable = total - qd;
                      const sel = s.episodes.filter((e) => epSel.has(epKey(e.season, e.episode))).length;
                      const allSel = selectable > 0 && sel === selectable;
                      const someSel = sel > 0 && !allSel;
                      return (
                        <div
                          key={s.number}
                          className={clsx(
                            "overflow-hidden rounded-xl border bg-ink-900/50 transition",
                            allSel || someSel ? "border-gold-500/20" : "border-white/6",
                          )}
                        >
                          <div className="flex items-center gap-2.5 px-3 py-2.5">
                            <button
                              onClick={() => toggleSeason(s.number)}
                              title={t("Toggle season")}
                              className={clsx(
                                "grid h-[18px] w-[18px] shrink-0 place-items-center rounded-md border transition",
                                allSel
                                  ? "border-gold-500 bg-gold-500"
                                  : someSel
                                    ? "border-gold-500 bg-gold-500/30"
                                    : "border-white/25 hover:border-white/45",
                              )}
                            >
                              {allSel && <Check className="h-3 w-3 text-ink-950" strokeWidth={3} />}
                              {someSel && <span className="h-[2px] w-2 rounded-sm bg-gold-300" />}
                            </button>
                            <button
                              onClick={() => toggleSeasonOpen(s.number)}
                              className="flex flex-1 items-center gap-1.5 text-left text-sm font-semibold text-slate-100"
                            >
                              {open ? (
                                <ChevronDown className="h-4 w-4 text-slate-500" />
                              ) : (
                                <ChevronRight className="h-4 w-4 text-slate-500" />
                              )}
                              {t("Season {n}", { n: s.number })}
                            </button>
                            <span className="flex items-center gap-2 text-xs">
                              {qd > 0 && (
                                <span
                                  className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-emerald-300/90"
                                  title={t("In the queue")}
                                >
                                  <ListVideo className="h-3 w-3" /> {qd}
                                </span>
                              )}
                              {dled > 0 && (
                                <span
                                  className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2 py-0.5 text-sky-300/90"
                                  title={t("Downloaded")}
                                >
                                  <HardDrive className="h-3 w-3" /> {dled}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => void toggleWatched(s.number, 0)}
                                disabled={watchBusyKey === `${s.number}:0`}
                                className={clsx(
                                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 transition",
                                  watched === total && total > 0
                                    ? "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                                    : watched > 0
                                      ? "bg-emerald-500/10 text-emerald-300/90 hover:bg-emerald-500/20"
                                      : "bg-white/4 text-slate-500 hover:bg-white/8 hover:text-slate-300",
                                )}
                                title={
                                  watched === total && total > 0
                                    ? t("Mark season unwatched")
                                    : t("Mark season watched")
                                }
                              >
                                {watchBusyKey === `${s.number}:0` ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Eye className="h-3 w-3" />
                                )}
                                {watched > 0 ? watched : null}
                              </button>
                              <span
                                className={clsx(
                                  "rounded-full px-2 py-0.5 font-medium",
                                  allSel ? "bg-gold-500/15 text-gold-300" : "bg-white/4 text-slate-400",
                                )}
                              >
                                {sel}/{selectable}
                              </span>
                            </span>
                          </div>
                          {open && (
                            <div className="border-t border-white/5">
                              {s.episodes.map((e) => {
                                const key = epKey(e.season, e.episode);
                                const on = epSel.has(key);
                                const have = matchingDownloads.get(key) || downloaded.get(key);
                                const dl = !!have;
                                const qed = queuedKeys.has(key);
                                return (
                                  <div
                                    key={key}
                                    className={clsx(
                                      "group flex items-center border-l-2 text-sm transition",
                                      qed
                                        ? "border-l-emerald-500/50 bg-emerald-500/5"
                                        : on
                                          ? "border-l-gold-500/60 bg-gold-500/[0.07]"
                                          : "border-l-transparent hover:bg-white/3",
                                    )}
                                  >
                                    {/* Selection lives in its own hit area on the left so a
                                        click anywhere else on the row simply plays the episode. */}
                                    <button
                                      type="button"
                                      role="checkbox"
                                      aria-checked={on}
                                      aria-label={t("Select episode {key}", { key })}
                                      disabled={qed}
                                      title={qed ? t("In the queue") : t("Select episode {key}", { key })}
                                      // Keep Shift+click from also selecting the row text.
                                      onMouseDown={(ev) => ev.shiftKey && ev.preventDefault()}
                                      onClick={(ev) => checkEpisode(key, ev.shiftKey)}
                                      className="group/check grid shrink-0 place-items-center self-stretch py-2 pl-[11px] pr-2.5 disabled:cursor-default"
                                    >
                                      <span
                                        aria-hidden
                                        className={clsx(
                                          "grid h-4 w-4 place-items-center rounded-sm border transition",
                                          qed
                                            ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-300"
                                            : on
                                              ? "border-gold-500 bg-gold-500 text-ink-950"
                                              : "border-white/20 bg-white/2 group-hover:border-white/35 group-hover/check:border-gold-400/80 group-hover/check:bg-gold-500/10",
                                        )}
                                      >
                                        {on && <Check className="h-2.5 w-2.5" strokeWidth={3.2} />}
                                        {qed && <ListVideo className="h-2.5 w-2.5" />}
                                      </span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(ev) => {
                                        if ((ev.ctrlKey || ev.metaKey) && !qed) {
                                          selectAnchor.current = key;
                                          toggleEpisode(key);
                                          return;
                                        }
                                        setPlaying({ season: e.season, episode: e.episode });
                                      }}
                                      title={t("Play {key}", { key })}
                                      className="group/play flex min-w-0 flex-1 items-center gap-2.5 py-2 pr-3 text-left"
                                    >
                                      {/* The number turns into a play button under the cursor. */}
                                      <span
                                        className={clsx(
                                          "relative grid h-6 w-7 shrink-0 place-items-center rounded-md text-xs font-bold tabular-nums transition",
                                          on ? "bg-gold-500/25 text-gold-200" : "bg-white/5 text-slate-400",
                                          "group-hover/play:bg-gold-500 group-hover/play:text-ink-950",
                                        )}
                                      >
                                        <span className="transition-opacity group-hover/play:opacity-0">{e.episode}</span>
                                        <Play
                                          aria-hidden
                                          className="absolute h-3.5 w-3.5 fill-current opacity-0 transition-opacity group-hover/play:opacity-100"
                                        />
                                      </span>
                                      <span
                                        className={clsx(
                                          "flex-1 truncate",
                                          e.watched ? "text-slate-500" : on ? "text-slate-100" : "text-slate-300",
                                        )}
                                      >
                                        <span className="block truncate">{e.title}</span>
                                        {have && (
                                          <span className="mt-0.5 block truncate text-[11px] font-normal text-sky-300/70"
                                            title={downloadedHint(have, t)}>
                                            {[have.resolution, voiceoverLabels(have.audio).join(", ") || t("Voiceover not recorded")].filter(Boolean).join(" · ")}
                                          </span>
                                        )}
                                      </span>
                                      {qed && (
                                        <span className="shrink-0 text-emerald-400/90" title={t("In the queue")}>
                                          <ListVideo className="h-3.5 w-3.5" />
                                        </span>
                                      )}
                                      {have && (
                                        <span
                                          // Amber rather than blue when the episode came out in a
                                          // different dub than the one asked for: it IS downloaded,
                                          // just not in what the picker above says.
                                          className={clsx(
                                            "shrink-0",
                                            have.audioFallback ? "text-amber-400/90" : "text-sky-400/80",
                                          )}
                                          title={downloadedHint(have, t)}
                                        >
                                          <HardDrive className="h-3.5 w-3.5" />
                                        </span>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void toggleWatched(e.season, e.episode)}
                                      disabled={watchBusyKey === `${e.season}:${e.episode}`}
                                      title={e.watched ? t("Mark as unwatched") : t("Mark as watched")}
                                      aria-label={e.watched ? t("Mark as unwatched") : t("Mark as watched")}
                                      className={clsx(
                                        "mr-1 shrink-0 rounded-lg p-1.5 transition",
                                        e.watched
                                          ? "text-emerald-400 hover:bg-emerald-500/15 hover:text-emerald-200"
                                          : "text-slate-600 hover:bg-white/[0.07] hover:text-slate-300",
                                      )}
                                    >
                                      {watchBusyKey === `${e.season}:${e.episode}` ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : e.watched ? (
                                        <Eye className="h-3.5 w-3.5" />
                                      ) : (
                                        <EyeOff className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                    {have?.exists && have.path && (
                                      <button
                                        type="button"
                                        onClick={() => void openLocalFile(have.path!)}
                                        title={t("Open downloaded file from disk")}
                                        className="mr-1 shrink-0 rounded-lg p-1.5 text-sky-400/80 transition hover:bg-sky-500/15 hover:text-sky-200"
                                      >
                                        <HardDrive className="h-4 w-4" />
                                      </button>
                                    )}
                                    {!qed && (
                                      <button
                                        type="button"
                                        disabled={downloadingEpKey === key}
                                        onClick={() => void downloadSingleEpisode(e)}
                                        title={`Скачать серию ${key} (через RAM → ${outputFolderShort || "диск"})`}
                                        aria-label={`Скачать ${key}`}
                                        className="mr-1 shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-sky-500/15 hover:text-sky-200 group-hover:text-slate-200"
                                      >
                                        {downloadingEpKey === key ? (
                                          <Loader2 className="h-4 w-4 animate-spin text-sky-300" />
                                        ) : (
                                          <Download className="h-4 w-4" />
                                        )}
                                      </button>
                                    )}
                                    <span aria-hidden className="w-1 shrink-0" />
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </Section>
              )}

              {/* Comments */}
              {typeof api.discoverComments === "function" && (
                <section className="rounded-2xl border border-white/8 bg-white/2 p-3.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleComments()}
                    className="flex w-full items-center justify-between text-left"
                  >
                    <span className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                      <MessageSquare className="h-4 w-4 text-gold-400" />
                      Комментарии зрителей
                      {comments.length > 0 && (
                        <span className="kw-num rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-normal text-slate-300">
                          {comments.length}
                        </span>
                      )}
                    </span>
                    <ChevronDown
                      className={clsx("h-4 w-4 text-slate-400 transition-transform", commentsOpen && "rotate-180")}
                    />
                  </button>
                  {commentsOpen && (
                    <div className="mt-3 space-y-2.5 border-t border-white/6 pt-3">
                      {commentsLoading ? (
                        <div className="flex items-center gap-2 py-2 text-xs text-slate-400">
                          <Loader2 className="h-4 w-4 animate-spin" /> Загрузка комментариев…
                        </div>
                      ) : comments.length === 0 ? (
                        <p className="text-xs text-slate-500">Комментариев пока нет.</p>
                      ) : (
                        comments.filter((c) => !c.deleted).slice(0, 25).map((c) => (
                          <div
                            key={String(c.id)}
                            className="rounded-xl border border-white/6 bg-white/3 px-3 py-2.5 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                              <span className="flex items-center gap-2 font-semibold text-slate-200">
                                {c.user?.avatar && (
                                  <img
                                    src={imgURL(c.user.avatar)}
                                    alt=""
                                    className="h-4 w-4 rounded-full object-cover"
                                  />
                                )}
                                {c.user?.name || "Зритель"}
                              </span>
                              {c.created > 0 && (
                                <span className="kw-num">
                                  {new Date(c.created * 1000).toLocaleDateString("ru-RU")}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-300">{c.message}</p>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </section>
              )}

              {series.length > 1 && (
                <Section icon={<Film className="h-4 w-4" />} title={t("From the same series")} hint={t("by year of release")}>
                  <SeriesRow
                    items={series}
                    onPick={onPick}
                    onPickMissing={
                      typeof api.resolveSources === "function"
                        ? (missingItem) =>
                            setExtraTarget({
                              title: missingItem.title,
                              originalTitle: missingItem.originalTitle,
                              year: missingItem.year,
                              imdbId: missingItem.imdbId,
                              kinopoiskId: missingItem.kinopoiskId,
                              poster: missingItem.poster,
                              isSerial: missingItem.isSerial,
                              season: missingItem.isSerial ? 1 : undefined,
                              episode: missingItem.isSerial ? 1 : undefined,
                              missing: true,
                            })
                        : undefined
                    }
                  />
                </Section>
              )}

              {/* Similar */}
              {similar.length > 0 && (
                <Section icon={<Sparkles className="h-4 w-4" />} title={t("Similar")}>
                  <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
                    {similar.slice(0, 12).map((it) => (
                      <button
                        key={it.id}
                        onClick={() => onPick(it)}
                        className="group w-24 shrink-0 text-left"
                        title={it.originalTitle || it.title}
                      >
                        <div className="overflow-hidden rounded-xl ring-1 ring-white/6 transition group-hover:ring-gold-500/40">
                          <img
                            src={imgURL(it.poster)}
                            alt={it.title}
                            loading="lazy"
                            className="h-36 w-24 object-cover transition duration-200 group-hover:scale-[1.04]"
                            onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")}
                          />
                        </div>
                        <p className="mt-1.5 truncate text-xs font-medium text-slate-300 transition group-hover:text-slate-100">
                          {it.title}
                        </p>
                        {it.year > 0 && <p className="truncate text-[11px] text-slate-500">{it.year}</p>}
                      </button>
                    ))}
                  </div>
                </Section>
              )}
            </div>

            {/* ── Download & Offline bar (cleanly separated from Watch/Personal hero controls) ── */}
            <div className="shrink-0 border-t border-white/8 bg-ink-900/80 px-5 py-3.5 backdrop-blur-xl sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <select
                    className="input w-auto"
                    title={t("Quality")}
                    value={quality}
                    onChange={(e) => {
                      qualityEditedRef.current = true;
                      setQuality(e.target.value);
                    }}
                  >
                    {["", ...(detail.qualities?.length ? detail.qualities : QUALITIES.filter(Boolean))].map((q) => (
                      <option key={q} value={q}>
                        {q === "" ? t("Auto (highest)") : formatQualityOption(q)}
                      </option>
                    ))}
                  </select>
                  {needsAudio ? (
                    <>
                      <button className="btn-primary" disabled>
                        <Mic2 className="h-4 w-4" />
                        {t("Choose a voiceover")}
                      </button>
                      <button
                        type="button"
                        onClick={jumpToAudioPicker}
                        className="btn-ghost border-gold-400/40 bg-gold-500/12 text-gold-200 hover:bg-gold-500/20"
                        title="Прокрутить вверх к выбору озвучки"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                        К озвучке
                      </button>
                    </>
                  ) : nothingLeft ? (
                    <button
                      className="btn border border-emerald-500/40 bg-emerald-500/16 text-emerald-200 hover:bg-emerald-500/24"
                      onClick={openQueue}
                      title={t("Open the queue")}
                    >
                      <Check className="h-4 w-4" />
                      {queuedSomething ? t("In the queue — open") : t("Already downloaded — open")}
                    </button>
                  ) : (
                    <button
                      className="btn-primary"
                      onClick={start}
                      // Nothing is pre-ticked when the voiceover can't be carried
                      // over, so the button waits for a choice instead of taking
                      // the click and answering with a toast.
                      disabled={
                        starting ||
                        (isSerial && selectedCount === 0) ||
                        needsAudio
                      }
                    >
                      {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                      {isSerial ? t("Download ({n})", { n: selectedCount }) : t("Download movie")}
                    </button>
                  )}
                  {/* Part of the title is already downloading and part isn't: the
                      button above takes the rest, this says where the first half
                      went. */}
                  {!nothingLeft && queuedCount > 0 && (
                    <button
                      className="text-xs font-medium text-emerald-300/90 underline-offset-2 hover:underline"
                      onClick={openQueue}
                    >
                      {t("{n} already in the queue", { n: queuedCount })}
                    </button>
                  )}
                  {isSerial && (
                    <button
                      className={clsx(
                        "btn-ghost",
                        followed && "border-gold-500/35 bg-gold-500/10 text-gold-300 hover:bg-gold-500/15",
                      )}
                      onClick={toggleFollow}
                      disabled={following}
                      title={
                        followed
                          ? t("Stop downloading new episodes of this series automatically")
                          : t("Download new episodes of the selected seasons as they appear on kino.watch")
                      }
                    >
                      {following ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rss className="h-4 w-4" />}
                      {followed ? t("Following") : t("Follow")}
                    </button>
                  )}
                  {resumeLocal?.path && (
                    <button
                      className="btn-ghost border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"
                      onClick={() => void openLocalFile(resumeLocal.path!)}
                      title={downloadedHint(resumeLocal, t)}
                    >
                      <HardDrive className="h-4 w-4" /> {t("Play from disk")}
                    </button>
                  )}
                  {!ffmpeg.ffmpegFound && (
                    <span className="text-xs text-ember-400">{t("ffmpeg not detected — required to download")}</span>
                  )}
                </div>

                {settings.outputPath && (
                  <span
                    title={`Папка загрузок: ${settings.outputPath}${settings.ramBuffer !== false ? " (сборка через RAM → диск)" : ""}`}
                    className="hidden items-center gap-1.5 rounded-full border border-white/8 bg-white/3 px-2.5 py-1 text-[11px] text-slate-400 md:inline-flex"
                  >
                    <HardDrive className="h-3 w-3 text-sky-400/80" />
                    <span className="max-w-[180px] truncate">
                      {settings.ramBuffer !== false ? "RAM → " : ""}
                      {outputFolderShort}
                    </span>
                  </span>
                )}
              </div>
            </div>
          </>
        ) : null}
      </div>
    </Modal>
    {playing && detail && (
      <Player
        // Not keyed by episode: a remount would drop fullscreen.
        key={detail.id}
        id={detail.id}
        season={playing.season}
        episode={playing.episode}
        title={detail.title}
        mediaType={detail.type}
        year={detail.year}
        poster={detail.poster}
        localPath={playingLocal?.path}
        localInfo={
          playingLocal
            ? [playingLocal.resolution, playingLocal.path?.split(".").pop()?.toUpperCase()].filter(Boolean).join(" · ")
            : undefined
        }
        episodes={(detail.seasons || []).flatMap((s) =>
          s.episodes.map((e) => ({ season: e.season, episode: e.episode, title: e.title })),
        )}
        onChangeEpisode={(season, episode) => setPlaying({ season, episode })}
        onNextTitle={(it) => {
          setPlaying(null);
          setNextTitle(it);
          onPick(it);
        }}
        onClose={() => setPlaying(null)}
      />
    )}
    {extraTarget && (
      <ExtraSourcesModal
        target={extraTarget}
        onClose={() => setExtraTarget(null)}
        onPlayStream={(sel) => {
          setExtraTarget(null);
          setExtPlay(sel);
        }}
      />
    )}
    {extPlay && (
      <Player
        key={extPlay.url}
        id={`ext:${extPlay.title}`}
        title={extPlay.title}
        poster={extPlay.poster}
        season={extPlay.season}
        episode={extPlay.episode}
        directPlayUrl={extPlay.url}
        directStreamType={extPlay.streamType}
        directSubtitles={extPlay.subtitles}
        onClose={() => setExtPlay(null)}
      />
    )}
    {nextTitle && <QuickPlayer key={nextTitle.id} item={nextTitle} onClose={() => setNextTitle(null)} />}
    </>
  );
}

// Tag is a compact hero pill (year, type, runtime, top quality).
function Tag({
  icon,
  accent,
  quality,
  children,
}: {
  icon?: React.ReactNode;
  accent?: boolean;
  quality?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
        quality
          ? "border-sky-400/35 bg-sky-500/15 font-semibold text-sky-200"
          : accent
            ? "border-gold-500/30 bg-gold-500/10 text-gold-200"
            : "border-white/9 bg-white/4 text-slate-300",
      )}
    >
      {icon}
      {children}
    </span>
  );
}

// Section is one labelled block of the card body (voiceover, episodes, similar),
// with an optional counter next to the heading and controls pinned right.
function Section({
  icon,
  title,
  hint,
  action,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  hint?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="mb-2.5 flex items-center gap-2">
        <span className="text-gold-400">{icon}</span>
        <h3 className="text-sm font-semibold text-slate-100">{title}</h3>
        {hint && <span className="text-xs font-normal text-slate-500">{hint}</span>}
        {action && <div className="ml-auto flex items-center gap-3 text-xs">{action}</div>}
      </div>
      {children}
    </section>
  );
}

// MetaRow renders a labelled metadata line (Director / Country / Cast). The
// label column has a fixed width so the values line up in one column instead of
// each row starting at its own offset.
function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <p className="flex gap-3 text-xs leading-relaxed">
      <span className="w-20 shrink-0 font-medium text-slate-500">{label}</span>
      <span className="min-w-0 flex-1 text-slate-300" title={value}>
        {value}
      </span>
    </p>
  );
}
