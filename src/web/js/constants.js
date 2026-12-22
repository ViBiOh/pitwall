export const MS_PER_SECOND = 1000;
export const SECONDS_PER_MINUTE = 60;
export const MINUTES_PER_HOUR = 60;
export const SECONDS_PER_HOUR = SECONDS_PER_MINUTE * MINUTES_PER_HOUR;
export const MS_PER_MINUTE = MS_PER_SECOND * SECONDS_PER_MINUTE;
export const HOURS_PER_DAY = 24;
export const JUST_NOW_SECONDS = 45;
export const HEX_RADIX = 16;
export const TAG_RUN_MAX = 8;
export const DECIMAL_RADIX = 10;
export const TENTHS = 10;
export const CODE_POINT_DIGITS = 4;
export const SECOND_DECIMALS = 1;
export const SUB_CENT_USD = 0.01;
export const PRECISE_COST_DECIMALS = 4;
export const COST_DECIMALS = 2;
export const BYTES_PER_KIB = 1024;
export const BYTES_PER_MIB = BYTES_PER_KIB * BYTES_PER_KIB;

export const DIFF_MAX_EDIT_DISTANCE = 1500;
export const DIFF_MAX_LINES = 20000;
export const DIFF_CONTEXT_LINES = 3;
export const DIFF_MAX_RENDERED_ROWS = 1500;

export const MAX_HEADING_LEVEL = 6;
export const MARKDOWN_MAX_DEPTH = 24;
export const MARKDOWN_MAX_LABEL = 500;
// Emphasis and code spans of a reply longer than this stay literal delimiters: finding the closer of a huge span is the quadratic part of inline parsing. Text shown as written only looks for code spans, a linear scan, so it has no such limit
export const MARKDOWN_MAX_SPAN = 4000;
// A wider table renders as a paragraph: short rows are padded to the header width, so a few KB of input could otherwise build millions of cells
export const MARKDOWN_MAX_COLUMNS = 64;
export const MARKDOWN_MAX_URL = 2000;
export const MARKDOWN_WORK_PER_CHAR = 16;
export const MARKDOWN_WORK_BASE = 4096;
export const MARKDOWN_MAX_INDENT = 3;
export const MARKDOWN_MIN_RULE_MARKS = 3;
export const MARKDOWN_MIN_FENCE_MARKS = 3;

export const SUMMARY_MAX_CHARS = 120;
export const TITLE_DISPLAY_CHARS = 120;
export const ONE_LINE_MAX_CHARS = 80;

export const BACKOFF_MS = [500, 1000, 2000, 4000, 8000, 15000];
export const BACKOFF_JITTER = 0.2;
export const HELLO_TIMEOUT_MS = 30000;
// A connection that lasts this long before dropping did work, so the next retry starts from the shortest delay; the hello frame alone proves nothing
export const STREAM_STABLE_MS = 10000;
export const STALL_HEARTBEATS = 3;

export const IME_KEY_CODE = 229;
export const KEY_CODE_PREFIX = 'Key';
export const BYTE_ORDER_MARK = 0xfeff;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const HTTP_UNAUTHORIZED = 401;
export const HTTP_NOT_FOUND = 404;
export const HTTP_TOO_MANY_REQUESTS = 429;
export const HTTP_NO_CONTENT = 204;

export const CODE_RECENTLY_ACTIVE = 'recently_active';
export const CODE_ALREADY_LIVE = 'already_live';
export const CODE_INVALID_CODE = 'invalid_code';
export const CODE_TOO_MANY_STREAMS = 'too_many_streams';
export const CODE_TIMEOUT = 'timeout';
export const CODE_NETWORK = 'network';
export const CODE_BAD_RESPONSE = 'bad_response';
export const CODE_HTTP_ERROR = 'http_error';
export const CODE_UNKNOWN = 'unknown';

export const METER_WARN_PERCENT = 70;
export const METER_DANGER_PERCENT = 90;
export const METER_FULL_PERCENT = 100;
export const COMPACT_COMMAND = '/compact';

export const PAST_PAGE_SIZE = 50;
export const PAST_REFRESH_MAX_PAGES = 6;
export const HISTORY_CACHE_MAX = 8;
export const REQUEST_TIMEOUT_MS = 60000;
// Base64 images and files go over an SSH forward; timing out while the server may still accept the message invites a duplicate send
export const UPLOAD_TIMEOUT_MS = 300000;
export const PROTOCOL_VERSION = 1;
export const TRANSCRIPT_RENDER_WINDOW = 300;
export const TRANSCRIPT_SHOW_EARLIER = 200;
export const STREAMING_RENDER_MS = 100;
export const CLEANUP_AGE_DAYS = [1, 7, 30];
export const CLEANUP_DEFAULT_DAYS = 30;
export const DELETE_CONFIRM_WORD = 'delete';
export const DRAFT_SAVE_MS = 300;
export const TOAST_MS = 5000;
export const UNDO_MS = 10000;
export const TICK_MS = 30000;
export const COPIED_MS = 1500;
export const APPROVAL_GUARD_MS = 500;
export const MIN_VISIBLE_RATIO = 0.5;
export const COLLAPSED_RESULT_LINES = 40;
export const PIN_THRESHOLD_PX = 80;
export const COMPOSER_MAX_HEIGHT_RATIO = 0.4;
export const FRAME_FLUSH_FALLBACK_MS = 50;
export const HOME_RECENT = 5;
export const TASK_TICK_MS = 1000;
export const MCP_TICK_MS = 1000;
export const CLOCK_PAD_DIGITS = 2;
export const TRACE_RENDER_MAX = 300;
export const COPY_LABEL_CHARS = 60;

export const SIDEBAR_DEFAULT_WIDTH = 272;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 480;
export const SIDEBAR_WIDTH_STEP = 16;

export const FILE_NAME_MAX_CHARS = 40;
export const SNIFF_BYTES = 12;

export const ICON_SMALL = 14;
export const ICON_MEDIUM = 16;
export const ICON_LARGE = 18;
export const ICON_XLARGE = 20;
export const COMMAND_MENU_MAX = 50;
export const WAKE_EFFECT_MS = 2400;
export const SWITCHER_MAX_ENTRIES = 50;
// The transcript renders a message again on every streamed chunk, so a huge block stays plain
export const HIGHLIGHT_MAX_CHARS = 20000;
// Prism's regexes take time quadratic in the length of a line (measured worst grammar, TypeScript: 1000 chars 16 ms, 4000 chars 250 ms, 20000 chars 4 s), so a line past this stays plain; 20000 chars of such lines cost about 0.3 s
export const HIGHLIGHT_MAX_LINE = 1000;
