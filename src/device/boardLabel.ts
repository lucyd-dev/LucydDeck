// User-facing deck model name for the one board the app knows by name.
export function boardLabel(board: string | null | undefined): string {
    if (board === "WAVESHARE_ESP32_S3_TOUCH_LCD_4_3") {
        return "Waveshare ESP32-S3 Touch LCD 4.3";
    }
    return board === null || board === undefined || board === "" ? "—" : "Unknown deck";
}
