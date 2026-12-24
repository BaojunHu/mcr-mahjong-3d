1、进入房间按照 东西南北的顺序 加入座位。 
2、强制用户加入对局的时候 给自己起名字，知道自己上家下家都是谁。有了缓存就不需要再二次起名字了。
3、移动端虽然反转了，但是判断布局的逻辑有问题，按理说横屏宽度是够的，游戏大厅应该是左右布局。


4、增加换风的操作, 增加圈的概念，从东家开始，赢的人上庄，输的人下庄当东家再次当下庄后，自动换为南风圈。做完以后结算画面完后就可以立即进入下一个对局。
5、增加’听‘的操作，可以主动点听加一番，点了听后 只能操作胡 ，不能胡的时候只能默认什么打什么。  并且听了牌就算不点听，也希望告诉用户当前他听什么牌，分别是多少番。右下角给个icon 然后可以点开就行


6、计分的疑问
<div class="result-card panel"><div class="result-head"><div class="result-title-wrap"><div class="result-kicker">本局结束</div><h2 class="result-title">上家 和牌</h2><p class="result-subtitle">自摸 · 共 4 番</p></div><div class="result-tile"><span class="result-tile-label">和牌张</span></div></div><div class="fan-list"><div class="fan-item"><div class="fan-name"><span class="fan-label">不求人</span></div><span class="fan-points">4 番</span></div></div><div class="settle-list"><div class="settle-item"><span class="settle-name">你</span><span class="settle-value minus">-12</span></div><div class="settle-item"><span class="settle-name">下家</span><span class="settle-value minus">-12</span></div><div class="settle-item"><span class="settle-name">对家</span><span class="settle-value minus">-12</span></div><div class="settle-item"><span class="settle-name">上家</span><span class="settle-value plus">+36</span></div></div><button class="btn primary result-again" type="button">再来一局</button></div>

 6.1为什么胡了四番 一个人输十二分  （对局开始的时候 已经设置了 【启用不足8番起胡的规则】 那你计分的时候也要把把 8分给去掉把。 【启用不足8番起胡的规则】 改为【8番起胡】默认关闭）
 6.2 胡了没有说明 是自摸，还是点炮，还是什么海底捞月，杠上开花啥的 没有打印出来
 6.3 没有将胡的用户名字输出出来，
 6.4 没有讲 胡的牌组 显示在结算画面。 期望还要显示 胡的哪一张。

 7、房间A只有一个真人,已经开始对局，我直接点浏览器的返回按钮，房间没有被销毁。我再点击创建房间或者点击房间B 会提示“你已经在房间里了”  ， 房间A 会显示对局中也无法加入
  7.1 玩家无法主动离开对局，这不合理，离开对局二次提示

8、移动端偶尔出现手指漂移，点击的时候会意外的点到旁边的牌（先禁止缩放）
9、移动端 没有显示记分板

打牌的声音，叫牌、吃碰胡杠、听 这些 要有人的声音

增加测试  所有人都有花牌的场景

操作完毕后  能不能弄一个字体特效，
比如 "碰"的时候 选择了碰，“碰”字 就会有个放大，有光散出来，然后渐渐透明的效果（要求有视觉冲击力），先写个DEMO 我 看看效果



出牌需要  第二次点击的逻辑， 第二次点击也要落在 上一次点击的牌上才能打出去
不能像现在一样点击任意位置 就出发了 [出牌】操作
