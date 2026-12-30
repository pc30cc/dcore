/**
 * News without Google: the pushes a phone asks for itself. A phone that says
 * so with its registration (`PUT /v1/devices/current`, `news`) has every push
 * put by for it as well, in a short list of its own, and asks for it
 * (`GET /v1/devices/current/news`): now and then from a background job
 * (`checks`), or at once when its quiet connection says that something waits
 * (`live`). A push that goes both ways has the same id on both.
 */

/** The settings without a stored row (app_config `news.settings`), and the bounds of the minutes. */
export const NEWS_SETTINGS_DEFAULT = { enabled: true, check_minutes: 15, live: true } as const;
/** Android runs a repeating background job every 15 minutes at the soonest. */
export const NEWS_BOUNDS = { checkMinutes: { min: 15, max: 720 } } as const;
/** The pushes a phone's list holds: the oldest goes when one more comes. */
export const NEWS_LIST_MAX = 30;
/** The longest a push waits in a list; one FCM would drop sooner (its TTL) goes then. */
export const NEWS_KEEP_MS = 3 * 86_400_000;
