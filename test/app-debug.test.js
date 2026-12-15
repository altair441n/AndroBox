const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const {
  expandComponentName,
  parseForegroundFromActivitiesDump,
  parseForegroundFromWindowDump,
  parseVisibleFragments,
  parsePmPathOutput,
  parsePackageListOutput,
  parseRuntimePermissions
} = require('../src/script/app-debug');

describe('app debug foreground page parser', () => {
  it('expands short activity class names against package name', () => {
    assert.deepEqual(expandComponentName('com.example.app', '.ui.MainActivity'), {
      packageName: 'com.example.app',
      activity: 'com.example.app.ui.MainActivity',
      shortActivity: '.ui.MainActivity'
    });
    assert.deepEqual(expandComponentName('com.example.app', 'com.other.SplashActivity'), {
      packageName: 'com.example.app',
      activity: 'com.other.SplashActivity',
      shortActivity: 'com.other.SplashActivity'
    });
  });

  it('parses topResumedActivity and legacy mResumedActivity from dumpsys activity activities', () => {
    const android14 = `
      Display #0 (activities from top to bottom):
        topResumedActivity=ActivityRecord{71192274 u0 com.photopic.qkrecovery/com.restore.files.RestoreActivity t1126}
    `;
    assert.deepEqual(parseForegroundFromActivitiesDump(android14), {
      packageName: 'com.photopic.qkrecovery',
      activity: 'com.restore.files.RestoreActivity',
      shortActivity: 'com.restore.files.RestoreActivity'
    });

    const android9 = `
      mResumedActivity: ActivityRecord{9a8b7c u0 com.example.demo/.HomeActivity t42}
    `;
    assert.deepEqual(parseForegroundFromActivitiesDump(android9), {
      packageName: 'com.example.demo',
      activity: 'com.example.demo.HomeActivity',
      shortActivity: '.HomeActivity'
    });
  });

  it('falls back to dumpsys window mCurrentFocus', () => {
    const winDump = `
      mCurrentFocus=Window{953449a u0 com.photopic.qkrecovery/.MainActivity}
    `;
    assert.deepEqual(parseForegroundFromWindowDump(winDump), {
      packageName: 'com.photopic.qkrecovery',
      activity: 'com.photopic.qkrecovery.MainActivity',
      shortActivity: '.MainActivity'
    });
  });

  it('extracts visible AndroidX and nested child fragments while skipping hidden and noise fragments', () => {
    const topDump = `
TASK 10 id=10
  ACTIVITY com.other.app/.OtherActivity 111111 pid=100
    Local FragmentActivity 111111 State:
      Active Fragments:
      OtherFragment{aaaaaa} (id=0x1)
        mState=7 mAdded=true mHidden=false
TASK 11 id=11
  ACTIVITY com.example.app/.MainActivity 222222 pid=200
    Local FragmentActivity 222222 State:
      Active Fragments:
      HomeFragment{1a2b3c4} (uuid id=0x7f080123 tag=home)
        mState=7 mWho=1
        mAdded=true mRemoving=false mHidden=false mDetached=false
        Child FragmentManager{999999}:
          Active Fragments:
          FeedListFragment{5d6e7f8} (uuid id=0x7f080456)
            mState=7 mAdded=true mHidden=false
          HiddenBannerFragment{abcdef0} (uuid id=0x7f080457)
            mState=5 mAdded=true mHidden=true
      ProfileFragment{9a0b1c2} (uuid id=0x7f080124 tag=profile)
        mState=5 mAdded=true mHidden=true
      SupportRequestManagerFragment{deadbeef} (uuid)
        mState=7 mAdded=true mHidden=false
      ReportFragment{cafebabe} (uuid)
        mState=7 mAdded=true mHidden=false
      Added Fragments:
        #0: HomeFragment{1a2b3c4}
        #1: ProfileFragment{9a0b1c2}
    View Hierarchy:
      DecorView
`;
    assert.deepEqual(
      parseVisibleFragments(topDump, {
        packageName: 'com.example.app',
        activity: 'com.example.app.MainActivity'
      }),
      ['HomeFragment', 'FeedListFragment']
    );
  });

  it('handles inline Active Fragments header, obfuscated ReportFragment, and ViewPager active tab filtering', () => {
    const whatsappDump = `
  ACTIVITY com.whatsapp/.home.ui.HomeActivity 88334bb pid=8475
    Local Activity 88334bb State:
      Active Fragments in 13b35e1:
        #0: 0OI{da6af06 #0 androidx.lifecycle.LifecycleDispatcher.report_fragment_tag}
          mState=5 mAdded=true mHidden=false
      Added Fragments:
        #0: 0OI{da6af06 #0 androidx.lifecycle.LifecycleDispatcher.report_fragment_tag}
    View Hierarchy:
      DecorView
    Local FragmentActivity 88334bb State:
      mCreated=true mResumed=true mStopped=false    Active Fragments:
    ConversationsFragment{487c41f} (a3169e31 id=0x7f0b2fcf tag=android:switcher:2131439567:200)
        mState=7 mAdded=true mHidden=false mMenuVisible=false
        Child FragmentManager{8d29e83 in ConversationsFragment{487c41f}}}:
          FragmentManager misc state:
            mParent=ConversationsFragment{487c41f}
    CommunityFragment{a66003a} (f7385434 id=0x7f0b2fcf tag=android:switcher:2131439567:600)
        mState=7 mAdded=true mHidden=false mMenuVisible=true
    UpdatesFragment{a8a236c} (68a71c7e id=0x7f0b2fcf tag=android:switcher:2131439567:300)
        mState=7 mAdded=true mHidden=false mMenuVisible=false
    Added Fragments:
      #0: ConversationsFragment{487c41f}
`;
    assert.deepEqual(
      parseVisibleFragments(whatsappDump, {
        packageName: 'com.whatsapp',
        activity: 'com.whatsapp.home.ui.HomeActivity'
      }),
      ['CommunityFragment']
    );
  });

  it('returns empty array when activity has no fragments (e.g. Compose or plain Activity)', () => {
    const topDump = `
TASK 11 id=11
  ACTIVITY com.example.compose/.MainActivity 222222 pid=200
    Local Activity 222222 State:
      mResumed=true
    View Hierarchy:
      DecorView
`;
    assert.deepEqual(
      parseVisibleFragments(topDump, {
        packageName: 'com.example.compose',
        activity: 'com.example.compose.MainActivity'
      }),
      []
    );
  });

  it('parses single and split pm path outputs', () => {
    assert.deepEqual(
      parsePmPathOutput('package:/data/app/~~abc/com.example.single-1/base.apk\n'),
      ['/data/app/~~abc/com.example.single-1/base.apk']
    );
    assert.deepEqual(
      parsePmPathOutput([
        'package:/data/app/~~xyz/com.example.gp-1/base.apk',
        'package:/data/app/~~xyz/com.example.gp-1/split_config.arm64_v8a.apk',
        'package:/data/app/~~xyz/com.example.gp-1/split_config.xxhdpi.apk'
      ].join('\n')),
      [
        '/data/app/~~xyz/com.example.gp-1/base.apk',
        '/data/app/~~xyz/com.example.gp-1/split_config.arm64_v8a.apk',
        '/data/app/~~xyz/com.example.gp-1/split_config.xxhdpi.apk'
      ]
    );
  });

  it('parses and sorts third-party package list output while filtering unsafe names', () => {
    const out = [
      'package:com.zeta.app',
      'package:com.alpha.app',
      'package:com.alpha.app',
      'package:bad;rm -rf /',
      ''
    ].join('\n');
    assert.deepEqual(parsePackageListOutput(out), ['com.alpha.app', 'com.zeta.app']);
  });

  it('parses runtime permissions and flags fixed permissions from dumpsys package', () => {
    const dump = `
    User 0: ceDataInode=12345 installed=true
      install permissions:
        android.permission.INTERNET: granted=true
      runtime permissions:
        android.permission.CAMERA: granted=true, flags=[ USER_SET|USER_SENSITIVE_WHEN_GRANTED ]
        android.permission.READ_MEDIA_IMAGES: granted=false, flags=[ USER_SENSITIVE_WHEN_GRANTED ]
        android.permission.POST_NOTIFICATIONS: granted=true, flags=[ SYSTEM_FIXED ]
      disabledComponents:
        com.example.DisabledActivity
`;
    assert.deepEqual(parseRuntimePermissions(dump), [
      {
        name: 'android.permission.CAMERA',
        granted: true,
        flags: ['USER_SET', 'USER_SENSITIVE_WHEN_GRANTED'],
        fixed: false
      },
      {
        name: 'android.permission.READ_MEDIA_IMAGES',
        granted: false,
        flags: ['USER_SENSITIVE_WHEN_GRANTED'],
        fixed: false
      },
      {
        name: 'android.permission.POST_NOTIFICATIONS',
        granted: true,
        flags: ['SYSTEM_FIXED'],
        fixed: true
      }
    ]);
  });
});
