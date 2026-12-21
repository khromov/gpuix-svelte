interface Run<T> {
	promise: Promise<T>;
	abort: AbortController;
	waiting: number;
}

/**
 * Results by key, kept up to `limit` bytes and dropped least recently used first, with one run in flight per key
 * shared by every caller waiting on it: what makes an image shown again, or on several elements, decode once.
 */
export function shared_cache<T>(limit: number, size_of: (value: T) => number) {
	const kept = new Map<string, T>();
	const running = new Map<string, Run<T>>();
	let bytes = 0;

	function keep(key: string, value: T) {
		const before = kept.get(key);
		if (before !== undefined) bytes -= size_of(before);
		kept.delete(key);
		// One value past the whole budget would push out everything else and still break it.
		if (size_of(value) > limit) return;
		kept.set(key, value);
		bytes += size_of(value);
		for (const [old, dropped] of kept) {
			if (bytes <= limit) break;
			kept.delete(old);
			bytes -= size_of(dropped);
		}
	}

	/** `run` gets a signal of its own, which aborts once no caller is waiting on it any more. */
	return async function get(key: string, run: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
		signal.throwIfAborted();
		const hit = kept.get(key);
		if (hit !== undefined) {
			kept.delete(key);
			kept.set(key, hit);
			return hit;
		}
		let job = running.get(key);
		if (job === undefined) {
			const abort = new AbortController();
			const promise = run(abort.signal)
				.then((value) => {
					// An abandoned run that finished anyway may land after a newer one for the key.
					if (!abort.signal.aborted) keep(key, value);
					return value;
				})
				.finally(() => {
					if (running.get(key)?.promise === promise) running.delete(key);
				});
			job = { promise, abort, waiting: 0 };
			running.set(key, job);
		}
		const shared = job;
		shared.waiting++;
		let leave = () => {};
		try {
			return await new Promise<T>((resolve, reject) => {
				leave = () => reject(signal.reason);
				shared.promise.then(resolve, reject);
				signal.addEventListener('abort', leave, { once: true });
			});
		} finally {
			// The caller's signal can outlive the wait (an `<img>` keeps its own), and the listener would hold the value past its eviction.
			signal.removeEventListener('abort', leave);
			// Taken out of `running` at once, so a caller arriving before the abort lands starts afresh instead of joining it.
			if (--shared.waiting === 0 && running.get(key) === shared) {
				running.delete(key);
				shared.abort.abort();
			}
		}
	};
}
