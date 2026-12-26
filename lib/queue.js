'use strict';

/**
 * Runs jobs strictly one after another, so the FRITZ!Box never has to answer several requests at the same time
 */
class JobQueue {
    /** Create an empty queue */
    constructor() {
        /** @type {import('./types').Job[]} */
        this.jobs = [];
        this.running = false;
        this.stopped = false;
    }

    /**
     * Add a job. If a job with the same key is still waiting, that one is used.
     *
     * @template T
     * @param {string} key - Name of the job
     * @param {() => Promise<T>} run - Function to execute
     * @param {boolean} [urgent] - Run before all other waiting jobs, e.g. for commands of the user
     * @returns {Promise<T>} Result of the job
     */
    add(key, run, urgent = false) {
        if (this.stopped) {
            return Promise.reject(new Error('Queue is stopped'));
        }
        const waiting = this.jobs.find(job => job.key === key);
        if (waiting) {
            return waiting.promise;
        }
        /** @type {(value: T) => void} */
        let resolve = () => {};
        /** @type {(error: Error) => void} */
        let reject = () => {};
        const promise = new Promise((resolvePromise, rejectPromise) => {
            resolve = resolvePromise;
            reject = rejectPromise;
        });
        const job = { key, run, resolve, reject, promise };
        if (urgent) {
            this.jobs.unshift(job);
        } else {
            this.jobs.push(job);
        }
        void this.work();
        return promise;
    }

    /**
     * Execute the waiting jobs
     */
    async work() {
        if (this.running) {
            return;
        }
        this.running = true;
        for (let job = this.jobs.shift(); job; job = this.jobs.shift()) {
            try {
                job.resolve(await job.run());
            } catch (error) {
                job.reject(error);
            }
        }
        this.running = false;
    }

    /**
     * Discard all waiting jobs and accept no new ones
     */
    stop() {
        this.stopped = true;
        for (const job of this.jobs.splice(0)) {
            job.reject(new Error('Queue is stopped'));
        }
    }
}

module.exports = { JobQueue };
