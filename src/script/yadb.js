const { exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const { getAdbCommand } = require('./settings');
const { showToast, showError } = require('./utils');

const YADB_REMOTE_PATH = '/data/local/tmp/yadb';

// 存储 YADB 是否已推送的状态，避免重复推送
const yadbPushed = new Set();

/**
 * 执行 YADB 命令的辅助函数
 * @param {string} deviceId - 设备 ID
 * @param {string} args - yadb 命令参数
 * @returns {Promise<string>}
 */
function runYadbCommand(deviceId, args) {
  return new Promise((resolve, reject) => {
    const adbCommand = getAdbCommand();
    const command = `${adbCommand} -s ${deviceId} shell app_process -Djava.class.path=${YADB_REMOTE_PATH} /data/local/tmp com.ysbing.yadb.Main ${args}`;
    
    exec(command, (error, stdout, stderr) => {
      if (error) {
        // 如果错误包含 "No such file or directory"，可能是 YADB 还没推送
        if (stderr.includes('No such file or directory')) {
          return reject(new Error('YADB executable not found on device. Please push it first.'));
        }
        return reject(error);
      }
      // YADB 似乎有时会将成功信息或错误信息都输出到 stderr
      if (stderr && !stderr.includes('Success')) {
         // 如果 stderr 包含内容但不是 'Success'，我们可能需要将其视为错误或警告
         console.warn(`YADB command produced output on stderr: ${stderr}`);
      }
      resolve(stdout.trim() || stderr.trim());
    });
  });
}

/**
 * 检查并推送 YADB 到设备
 * @param {string} deviceId - 设备 ID
 * @returns {Promise<void>}
 */
async function pushYadb(deviceId) {
  if (yadbPushed.has(deviceId)) {
    return;
  }

  const adbCommand = getAdbCommand();
  // 1. 检查文件是否存在
  const checkCommand = `${adbCommand} -s ${deviceId} shell "ls ${YADB_REMOTE_PATH}"`;
  
  try {
    await new Promise((resolve, reject) => {
      exec(checkCommand, (err, stdout) => {
        if (err || !stdout.includes(YADB_REMOTE_PATH)) {
          reject('File not found');
        } else {
          resolve();
        }
      });
    });
    console.log(`YADB 在设备 ${deviceId} 上已存在。`);
    yadbPushed.add(deviceId);
  } catch (e) {
    // 2. 文件不存在，执行推送
    console.log(`YADB 在设备 ${deviceId} 上不存在，正在推送...`);
    const yadbLocalPath = path.join(utools.getAppPath(), 'src', 'res', 'bin', 'yadb');
    
    if (!fs.existsSync(yadbLocalPath)) {
        showError('YADB binary not found in plugin resources.');
        throw new Error('YADB binary not found at ' + yadbLocalPath);
    }

    const pushCommand = `${adbCommand} -s ${deviceId} push "${yadbLocalPath}" "${YADB_REMOTE_PATH}"`;
    await new Promise((resolve, reject) => {
      exec(pushCommand, (err, stdout) => {
        if (err) {
          showError(`推送 YADB 失败: ${err.message}`);
          return reject(err);
        }
        console.log(`YADB 已成功推送到设备 ${deviceId}。`);
        yadbPushed.add(deviceId);
        resolve();
      });
    });
  }
}

/**
 * 输入文本
 * @param {string} text - 要输入的文本
 */
async function inputText(text) {
  const deviceId = window.services.getSelectedDeviceId();
  if (!deviceId) {
    showError('没有选择设备');
    return;
  }
  try {
    await pushYadb(deviceId);
    const result = await runYadbCommand(deviceId, `-keyboard "${text}"`);
    showToast('文本输入成功');
    console.log('inputText result:', result);
  } catch (error) {
    showError(`文本输入失败: ${error.message}`);
    console.error('inputText error:', error);
  }
}

/**
 * 将文本写入剪贴板
 * @param {string} text - 要写入剪贴板的文本
 */
async function writeToClipboard(text) {
  const deviceId = window.services.getSelectedDeviceId();
  if (!deviceId) {
    showError('没有选择设备');
    return;
  }
  try {
    await pushYadb(deviceId);
    const result = await runYadbCommand(deviceId, `-writeClipboard "${text}"`);
    showToast('已发送到剪贴板');
    console.log('writeToClipboard result:', result);
  } catch (error) {
    showError(`发送到剪贴板失败: ${error.message}`);
    console.error('writeToClipboard error:', error);
  }
}

/**
 * 读取剪贴板内容
 * @returns {Promise<string>}
 */
async function readFromClipboard() {
    const deviceId = window.services.getSelectedDeviceId();
    if (!deviceId) {
        showError('没有选择设备');
        return;
    }
    try {
        await pushYadb(deviceId);
        const content = await runYadbCommand(deviceId, '-readClipboard');
        if (content) {
            utools.copyText(content);
            showToast('设备剪贴板内容已复制');
        } else {
            showToast('设备剪贴板为空');
        }
        return content;
    } catch (error) {
        showError(`读取剪贴板失败: ${error.message}`);
        console.error('readFromClipboard error:', error);
        throw error;
    }
}

module.exports = {
  inputText,
  writeToClipboard,
  readFromClipboard,
};