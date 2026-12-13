#include "board_lcd.h"

#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_lcd_panel_rgb.h"
#include "esp_lcd_touch_gt911.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "lcd";

#define I2C_SDA     GPIO_NUM_8
#define I2C_SCL     GPIO_NUM_9
#define I2C_HZ      (400 * 1000)
#define I2C_TIMEOUT 100  // ms

// CH422G: a write to 0x24 sets the mode, a write to 0x38 sets the outputs.
#define CH422_ADDR_MODE 0x24
#define CH422_ADDR_IO   0x38
#define CH422_IO_OE     0x01
#define EXIO_TP_RST  (1u << 1)  // GT911 reset, active low
#define EXIO_BL      (1u << 2)  // backlight
#define EXIO_LCD_RST (1u << 3)  // LCD reset, active low
#define EXIO_SD_CS   (1u << 4)  // TF card CS, active low: keep high. EXIO5 USB_SEL stays 0.
#define EXIO_BASE    (EXIO_TP_RST | EXIO_LCD_RST | EXIO_SD_CS)
#define PROBE_TRIES  3

#define TOUCH_INT     GPIO_NUM_4
#define LCD_PCLK_HZ   (16 * 1000 * 1000)
#define LCD_BOUNCE_PX (BOARD_LCD_H_RES * 20)

static i2c_master_bus_handle_t s_bus;
static i2c_master_dev_handle_t s_mode;
static i2c_master_dev_handle_t s_io;
static uint8_t s_out = EXIO_BASE;

static esp_err_t add_dev(uint16_t addr, i2c_master_dev_handle_t *h)
{
    i2c_device_config_t dev = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = addr,
        .scl_speed_hz = I2C_HZ,
    };
    return i2c_master_bus_add_device(s_bus, &dev, h);
}

static esp_err_t exp_write(i2c_master_dev_handle_t dev, uint8_t v)
{
    return i2c_master_transmit(dev, &v, 1, I2C_TIMEOUT);
}

static esp_err_t exp_out(uint8_t v)
{
    s_out = v;
    return exp_write(s_io, v);
}

// Bus plus CH422G. The 0x38 port can NACK right after power-up, so it gets a few tries.
static esp_err_t expander_init(void)
{
    i2c_master_bus_config_t cfg = {
        .i2c_port = I2C_NUM_0,
        .sda_io_num = I2C_SDA,
        .scl_io_num = I2C_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
    };
    esp_err_t err = i2c_new_master_bus(&cfg, &s_bus);
    if (err != ESP_OK) {
        return err;
    }
    err = i2c_master_probe(s_bus, CH422_ADDR_MODE, I2C_TIMEOUT);
    for (int i = 0; err == ESP_OK && i < PROBE_TRIES; i++) {
        if (i > 0) {
            vTaskDelay(pdMS_TO_TICKS(10));
        }
        err = i2c_master_probe(s_bus, CH422_ADDR_IO, I2C_TIMEOUT);
        if (err == ESP_OK) {
            break;
        }
    }
    if (err == ESP_OK) {
        err = add_dev(CH422_ADDR_MODE, &s_mode);
    }
    if (err == ESP_OK) {
        err = add_dev(CH422_ADDR_IO, &s_io);
    }
    if (err != ESP_OK) {
        s_mode = s_io = NULL;
    }
    return err;
}

// All EXIO pins out, LCD out of reset, GT911 reset with INT low (selects address 0x5D).
static esp_err_t power_and_touch_reset(void)
{
    esp_err_t err = exp_write(s_mode, CH422_IO_OE);
    if (err == ESP_OK) {
        err = exp_out(EXIO_BASE & ~EXIO_TP_RST);
    }
    if (err != ESP_OK) {
        return err;
    }
    gpio_config_t io = {.pin_bit_mask = 1ULL << TOUCH_INT, .mode = GPIO_MODE_INPUT_OUTPUT};
    gpio_config(&io);
    vTaskDelay(pdMS_TO_TICKS(100));
    gpio_set_level(TOUCH_INT, 0);
    vTaskDelay(pdMS_TO_TICKS(100));
    err = exp_out(EXIO_BASE);  // TP_RST high
    vTaskDelay(pdMS_TO_TICKS(200));
    return err;
}

// Stream mode (refresh_on_demand off) with a bounce buffer: the frame buffer stays in PSRAM and
// the DMA reads internal RAM. With CONFIG_SPIRAM_XIP_FROM_PSRAM and CONFIG_LCD_RGB_ISR_IRAM_SAFE
// (sdkconfig.defaults) the refill keeps running while flash is written.
static esp_err_t panel_init(esp_lcd_panel_handle_t *panel)
{
    esp_lcd_rgb_panel_config_t cfg = {
        .clk_src = LCD_CLK_SRC_DEFAULT,
        .timings = {
            .pclk_hz = LCD_PCLK_HZ,
            .h_res = BOARD_LCD_H_RES,
            .v_res = BOARD_LCD_V_RES,
            .hsync_pulse_width = 4,
            .hsync_back_porch = 8,
            .hsync_front_porch = 8,
            .vsync_pulse_width = 4,
            .vsync_back_porch = 8,
            .vsync_front_porch = 8,
            .flags = {.pclk_active_neg = 1},
        },
        .data_width = 16,
        .bits_per_pixel = 16,
        .num_fbs = 1,
        .bounce_buffer_size_px = LCD_BOUNCE_PX,
        .dma_burst_size = 64,
        .hsync_gpio_num = GPIO_NUM_46,
        .vsync_gpio_num = GPIO_NUM_3,
        .de_gpio_num = GPIO_NUM_5,
        .pclk_gpio_num = GPIO_NUM_7,
        .disp_gpio_num = GPIO_NUM_NC,
        // D0..D15 = B0..B4, G0..G5, R0..R4 (RGB565).
        .data_gpio_nums = {14, 38, 18, 17, 10, 39, 0, 45, 48, 47, 21, 1, 2, 42, 41, 40},
        .flags = {.fb_in_psram = 1},
    };
    esp_err_t err = esp_lcd_new_rgb_panel(&cfg, panel);
    if (err == ESP_OK) {
        err = esp_lcd_panel_init(*panel);
        if (err != ESP_OK) {
            esp_lcd_panel_del(*panel);
        }
    }
    if (err != ESP_OK) {
        *panel = NULL;
    }
    return err;
}

static esp_err_t touch_init(esp_lcd_touch_handle_t *touch)
{
    esp_lcd_panel_io_handle_t io = NULL;
    esp_lcd_panel_io_i2c_config_t io_cfg = ESP_LCD_TOUCH_IO_I2C_GT911_CONFIG();
    io_cfg.scl_speed_hz = I2C_HZ;
    esp_err_t err = esp_lcd_new_panel_io_i2c(s_bus, &io_cfg, &io);
    if (err != ESP_OK) {
        return err;
    }
    esp_lcd_touch_config_t cfg = {
        .x_max = BOARD_LCD_H_RES,
        .y_max = BOARD_LCD_V_RES,
        .rst_gpio_num = GPIO_NUM_NC,  // reset is EXIO1
        .int_gpio_num = TOUCH_INT,
    };
    err = esp_lcd_touch_new_i2c_gt911(io, &cfg, touch);
    if (err != ESP_OK) {
        esp_lcd_panel_io_del(io);
        *touch = NULL;
    }
    return err;
}

bool board_lcd_init(board_lcd_t *lcd)
{
    *lcd = (board_lcd_t){0};
    const char *step = "expander";
    esp_err_t err = expander_init();
    if (err == ESP_OK) {
        step = "power";
        err = power_and_touch_reset();
    }
    if (err == ESP_OK) {
        step = "panel";
        err = panel_init(&lcd->panel);
    }
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "no display (%s: %s), running headless", step, esp_err_to_name(err));
        return false;
    }
    err = touch_init(&lcd->touch);
    ESP_LOGI(TAG, "panel %dx%d bounce=%d px, touch %s", BOARD_LCD_H_RES, BOARD_LCD_V_RES,
             LCD_BOUNCE_PX, err == ESP_OK ? "gt911" : esp_err_to_name(err));
    return true;
}

void board_lcd_backlight(bool on)
{
    if (s_io != NULL) {
        exp_out(on ? (s_out | EXIO_BL) : (s_out & ~EXIO_BL));
    }
}
