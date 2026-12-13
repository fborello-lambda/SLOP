#include "relays.h"

#include <stdio.h>
#include "bench_proto.h"
#include "driver/i2c_master.h"
#include "esp_io_expander_tca9554.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "relays";

#define I2C_SDA    42
#define I2C_SCL    41
#define ALL_RELAYS 0xffu

static esp_io_expander_handle_t s_io;   // set only after every relay is OFF
static esp_io_expander_handle_t s_dev;  // the expander, kept so relays_init can retry
static i2c_master_bus_handle_t s_bus;
static SemaphoreHandle_t s_lock;
static uint8_t s_mask;  // commanded state, bit n-1 = relay n

// Safe to call again after a failure: it keeps the lock, the bus and the expander it
// already made and retries only the steps that are left.
esp_err_t relays_init(void)
{
    if (s_lock == NULL) {
        s_lock = xSemaphoreCreateMutex();
    }
    if (s_lock == NULL) {
        return ESP_ERR_NO_MEM;
    }

    esp_err_t err = ESP_OK;
    if (s_bus == NULL) {
        i2c_master_bus_config_t bus_cfg = {
            .i2c_port = I2C_NUM_0,
            .sda_io_num = I2C_SDA,
            .scl_io_num = I2C_SCL,
            .clk_source = I2C_CLK_SRC_DEFAULT,
            .glitch_ignore_cnt = 7,
            .flags.enable_internal_pullup = true,
        };
        err = i2c_new_master_bus(&bus_cfg, &s_bus);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "i2c bus: %s", esp_err_to_name(err));
            s_bus = NULL;
            return err;
        }
    }

    // The component resets the chip: all pins to input, output register 0xff. The chip keeps
    // its registers across an ESP32 reset, so this also releases relays a previous run left on.
    if (s_dev == NULL) {
        err = esp_io_expander_new_i2c_tca9554(s_bus, ESP_IO_EXPANDER_I2C_TCA9554_ADDRESS_000,
                                              &s_dev);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "tca9554 at 0x20: %s", esp_err_to_name(err));
            s_dev = NULL;
            return err;
        }
    }

    // Trap: esp_io_expander_set_level refuses pins in input mode, and turning the pins to
    // output first would drive the reset value 0xff, every relay ON, for a moment. So write
    // the output register to 0 through the driver hook (it also updates the driver's cached
    // copy), and only then turn the pins to output.
    err = s_dev->write_output_reg(s_dev, 0x00);
    if (err == ESP_OK) {
        err = esp_io_expander_set_dir(s_dev, ALL_RELAYS, IO_EXPANDER_OUTPUT);
    }
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "all off: %s", esp_err_to_name(err));
        return err;
    }
    s_mask = 0;
    s_io = s_dev;

    uint8_t pins = 0xff;
    relays_readback(&pins);
    ESP_LOGI(TAG, "all relays off, expander pins 0x%02x", pins);
    return ESP_OK;
}

bool relays_ready(void)
{
    return s_io != NULL;
}

esp_err_t relays_set(int ch, bool on, bool *changed)
{
    if (changed != NULL) {
        *changed = false;
    }
    if (ch < 1 || ch > RELAY_COUNT) {
        return ESP_ERR_INVALID_ARG;
    }
    if (s_io == NULL) {
        return ESP_ERR_INVALID_STATE;
    }
    uint8_t bit = (uint8_t)(1u << (ch - 1));
    xSemaphoreTake(s_lock, portMAX_DELAY);
    esp_err_t err = ESP_OK;
    if (((s_mask & bit) != 0) != on) {
        err = esp_io_expander_set_level(s_io, bit, on ? 1 : 0);
        if (err == ESP_OK) {
            s_mask = on ? (s_mask | bit) : (s_mask & ~bit);
            if (changed != NULL) {
                *changed = true;
            }
            // Inside the lock, so relay events come out in the order of the changes.
            char line[96];
            if (bench_fmt_relay(line, sizeof(line), esp_timer_get_time() / 1000, ch, on) >= 0) {
                printf("%s\n", line);
            }
        }
    }
    xSemaphoreGive(s_lock);
    return err;
}

uint8_t relays_mask(void)
{
    return s_mask;
}

esp_err_t relays_readback(uint8_t *pins)
{
    if (s_io == NULL) {
        return ESP_ERR_INVALID_STATE;
    }
    uint32_t level = 0;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    esp_err_t err = esp_io_expander_get_level(s_io, ALL_RELAYS, &level);
    xSemaphoreGive(s_lock);
    if (err == ESP_OK) {
        *pins = (uint8_t)level;
    }
    return err;
}
