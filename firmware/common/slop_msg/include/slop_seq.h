// Per-source seq tracker for slop_msg_t.seq (8 bits, wraps at 255).
// A receiver keeps one tracker per source and feeds it every frame it gets from that source.
//
// The gap of a frame is the count of seq numbers between the newest frame and it:
// gap = (seq - last - 1) mod 256.
//
// - A gap of 0 is the next frame.
// - A gap of 1..127 counts the frames in between as lost.
// - A gap of 128 or more is a duplicate or an older, reordered frame (the same seq, or a
//   step back). It counts as dup and does not move the last seq.
// - Reset the tracker when the source restarts or is learned again, so the new start of
//   its counter is not counted as loss or dup.
//
// Every message type of a node shares its counter, HELLO too. A receiver that does not see
// every type (the controller sees no node HELLO) gets gaps that are not losses.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define SLOP_SEQ_DUP_GAP 128  // a gap of this or more is a duplicate

typedef struct {
    bool have;      // false until the first frame after a reset
    uint8_t last;   // seq of the newest frame
    uint32_t rx;    // frames fed in
    uint32_t gaps;  // seq numbers skipped
    uint32_t dup;   // repeated or older frames
} slop_seq_t;

// Forget the last seq. The counters keep counting.
static inline void slop_seq_reset(slop_seq_t *t)
{
    t->have = false;
}

// True when seq would count as a duplicate or an older frame. Does not change t.
static inline bool slop_seq_is_dup(const slop_seq_t *t, uint8_t seq)
{
    return t->have && (uint8_t)(seq - t->last - 1) >= SLOP_SEQ_DUP_GAP;
}

// Feed one received seq. Returns the number of seq numbers skipped before it
// (0 for the next frame, the first frame and a dup).
static inline uint8_t slop_seq_track(slop_seq_t *t, uint8_t seq)
{
    uint8_t gap = 0;
    t->rx++;
    if (t->have) {
        gap = (uint8_t)(seq - t->last - 1);
        if (gap >= SLOP_SEQ_DUP_GAP) {
            t->dup++;
            return 0;  // an old or repeated frame does not move last back
        }
        t->gaps += gap;
    }
    t->have = true;
    t->last = seq;
    return gap;
}

// The seq the tracker expects next. Only valid when t->have is true.
static inline uint8_t slop_seq_next(const slop_seq_t *t)
{
    return (uint8_t)(t->last + 1);
}
