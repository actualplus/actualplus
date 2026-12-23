// @ts-check
'use strict';

/**
 * @typedef {{ name: string, width: number, height: number, ratio: number }} SplashDevice
 */

/**
 * iOS splash screen device definitions for Add-to-Home-Screen PWAs.
 * Physical splash size: width*ratio × height*ratio pixels (portrait).
 * Devices not matched fall back gracefully to manifest background_color.
 *
 * KEEP IN SYNC with web/login.html <link rel="apple-touch-startup-image"> tags.
 *
 * @type {SplashDevice[]}
 */
const IOS_SPLASH = [
  { name: 'se-8',        width: 375, height: 667,  ratio: 2 }, // iPhone SE / 8
  { name: '11-xr',       width: 414, height: 896,  ratio: 2 }, // iPhone 11 / XR
  { name: 'x-xs-mini',   width: 375, height: 812,  ratio: 3 }, // iPhone X / XS / 11 Pro / 12/13 mini
  { name: '12-13-14',    width: 390, height: 844,  ratio: 3 }, // iPhone 12 / 13 / 14
  { name: '14-pro-15',   width: 393, height: 852,  ratio: 3 }, // iPhone 14 Pro / 15 / 15 Pro / 16
  { name: 'plus-max',    width: 428, height: 926,  ratio: 3 }, // iPhone 12/13/14 Plus/Max
  { name: '15-plus-max', width: 430, height: 932,  ratio: 3 }, // iPhone 15 Plus / 15 Pro Max / 16 Plus
  { name: '16-pro',      width: 402, height: 874,  ratio: 3 }, // iPhone 16 Pro / 17 Pro
  { name: '16-pro-max',  width: 440, height: 956,  ratio: 3 }, // iPhone 16 Pro Max / 17 Pro Max
  { name: '17-air',      width: 420, height: 912,  ratio: 3 }, // iPhone Air
];

module.exports = { IOS_SPLASH };
