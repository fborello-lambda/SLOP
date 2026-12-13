#include "slop_ota_session.h"

#include <string.h>

void slop_ota_session_init(slop_ota_session_t *s)
{
    memset(s, 0, sizeof(*s));
}

static void drop(slop_ota_session_t *s, const slop_ota_port_t *port, const char *why)
{
    if (!s->active) {
        return;
    }
    port->abort(port->ctx);
    s->active = false;
    port->note(port->ctx, why);
}

static void on_begin(slop_ota_session_t *s, const slop_ota_port_t *port,
                     const slop_ota_frame_t *f)
{
    if (f->len != SLOP_OTA_BEGIN_LEN) {
        port->reply(port->ctx, f->seq, "len", NULL);
        return;
    }
    // A new BEGIN starts over: the host lost the ack of the last one, or restarted.
    drop(s, port, "transfer dropped: new BEGIN");
    uint32_t size = slop_ota_u32(f->payload);
    const char *label = NULL;
    uint32_t slot_size = 0;
    if (!port->next_slot(port->ctx, &label, &slot_size)) {
        port->reply(port->ctx, f->seq, "slot", NULL);
        return;
    }
    if (size == 0 || size > slot_size) {
        port->note(port->ctx, "image size is 0 or larger than the slot");
        port->reply(port->ctx, f->seq, "size", NULL);
        return;
    }
    slop_ota_port_result_t r = port->begin(port->ctx);
    if (r != SLOP_OTA_PORT_OK) {
        // ESP-IDF refuses an update while the running app waits for its health check. The
        // host retries on "pending_verify": the check may pass within its BEGIN window.
        port->reply(port->ctx, f->seq, r == SLOP_OTA_PORT_PENDING_VERIFY ? "pending_verify" : "begin",
                    NULL);
        return;
    }
    s->active = true;
    s->slot = label;
    s->size = size;
    s->written = 0;
    s->next_seq = 1;
    memcpy(s->sha, f->payload + 4, SLOP_OTA_SHA256_LEN);
    port->sha_start(port->ctx);
    port->reply(port->ctx, f->seq, NULL, label);
}

static void on_data(slop_ota_session_t *s, const slop_ota_port_t *port, const slop_ota_frame_t *f)
{
    if (!s->active) {
        port->reply(port->ctx, f->seq, "state", NULL);
        return;
    }
    // The frame before the expected one: the host lost our ack and sent it again. It is
    // written already, so ack it and write nothing. seq 0 is BEGIN's, never a DATA frame, so
    // with next_seq 1 there is no earlier DATA frame to repeat.
    if (f->seq != 0 && f->seq + 1 == s->next_seq) {
        port->reply(port->ctx, f->seq, NULL, NULL);
        return;
    }
    if (f->seq != s->next_seq) {
        port->reply(port->ctx, f->seq, "seq", NULL);
        return;
    }
    if (f->len == 0 || s->written + f->len > s->size) {
        port->reply(port->ctx, f->seq, "size", NULL);
        return;
    }
    if (port->write(port->ctx, f->payload, f->len) != SLOP_OTA_PORT_OK) {
        drop(s, port, "transfer dropped: flash write failed");
        port->reply(port->ctx, f->seq, "write", NULL);
        return;
    }
    port->sha_update(port->ctx, f->payload, f->len);
    s->written += f->len;
    s->next_seq++;
    port->reply(port->ctx, f->seq, NULL, NULL);
}

static slop_ota_action_t on_end(slop_ota_session_t *s, const slop_ota_port_t *port,
                                const slop_ota_frame_t *f)
{
    if (!s->active) {
        port->reply(port->ctx, f->seq, "state", NULL);
        return SLOP_OTA_KEEP;
    }
    if (f->seq != s->next_seq) {
        port->reply(port->ctx, f->seq, "seq", NULL);
        return SLOP_OTA_KEEP;
    }
    if (s->written != s->size) {
        drop(s, port, "transfer dropped: END before the whole image");
        port->reply(port->ctx, f->seq, "size", NULL);
        return SLOP_OTA_KEEP;
    }
    uint8_t sha[SLOP_OTA_SHA256_LEN];
    port->sha_finish(port->ctx, sha);
    if (memcmp(sha, s->sha, sizeof(sha)) != 0) {
        drop(s, port, "transfer dropped: SHA-256 mismatch");
        port->reply(port->ctx, f->seq, "sha256", NULL);
        return SLOP_OTA_KEEP;
    }
    // end frees the handle on failure too, so the session is over either way.
    s->active = false;
    slop_ota_port_result_t r = port->end(port->ctx);
    if (r != SLOP_OTA_PORT_OK) {
        port->note(port->ctx, "image refused by the OTA check");
        port->reply(port->ctx, f->seq, r == SLOP_OTA_PORT_BAD_IMAGE ? "image" : "end", NULL);
        return SLOP_OTA_KEEP;
    }
    if (port->set_boot(port->ctx) != SLOP_OTA_PORT_OK) {
        port->reply(port->ctx, f->seq, "boot", NULL);
        return SLOP_OTA_KEEP;
    }
    port->reply(port->ctx, f->seq, NULL, s->slot);
    return SLOP_OTA_RESTART;
}

slop_ota_action_t slop_ota_session_frame(slop_ota_session_t *s, const slop_ota_port_t *port,
                                         const slop_ota_frame_t *f, int64_t now_us)
{
    s->last_us = now_us;
    switch (f->type) {
    case SLOP_OTA_BEGIN: on_begin(s, port, f); return SLOP_OTA_KEEP;
    case SLOP_OTA_DATA: on_data(s, port, f); return SLOP_OTA_KEEP;
    case SLOP_OTA_END: return on_end(s, port, f);
    case SLOP_OTA_ABORT:
        drop(s, port, "transfer dropped: host abort");
        port->reply(port->ctx, f->seq, NULL, NULL);
        return SLOP_OTA_KEEP;
    default: port->reply(port->ctx, f->seq, "type", NULL); return SLOP_OTA_KEEP;
    }
}

void slop_ota_session_refused(const slop_ota_port_t *port, slop_ota_parse_t why, uint16_t seq)
{
    if (why == SLOP_OTA_PARSE_BAD_CRC) {
        port->reply(port->ctx, seq, "crc", NULL);
    } else if (why == SLOP_OTA_PARSE_BAD_LEN) {
        port->reply(port->ctx, seq, "len", NULL);
    }
}

bool slop_ota_session_idle(slop_ota_session_t *s, const slop_ota_port_t *port, int64_t now_us)
{
    if (!s->active || now_us - s->last_us <= SLOP_OTA_SESSION_IDLE_US) {
        return false;
    }
    drop(s, port, "transfer dropped: host silent for 30 s");
    return true;
}
