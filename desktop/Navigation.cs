using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Windows.Forms;

internal sealed class TrayColors : ProfessionalColorTable {
    readonly Color background,hover,stroke;
    internal TrayColors(bool dark){
        background=dark?Color.FromArgb(44,44,44):Color.FromArgb(252,252,252);
        hover=dark?Color.FromArgb(61,61,61):Color.FromArgb(237,237,237);
        stroke=dark?Color.FromArgb(71,71,71):Color.FromArgb(220,220,220);
    }
    public override Color ToolStripDropDownBackground{get{return background;}}
    public override Color ImageMarginGradientBegin{get{return background;}}
    public override Color ImageMarginGradientMiddle{get{return background;}}
    public override Color ImageMarginGradientEnd{get{return background;}}
    public override Color MenuItemSelected{get{return hover;}}
    public override Color MenuItemBorder{get{return hover;}}
    public override Color MenuBorder{get{return stroke;}}
    public override Color CheckBackground{get{return hover;}}
    public override Color CheckSelectedBackground{get{return hover;}}
}

// A native rail keeps navigation available while WebView2 loads or reconnects.
internal sealed class Navigation : Panel {
    sealed class Item : Button {
        internal string Symbol;
        internal bool Chosen, Over, Pressed;
        internal readonly string Route, Zh, En;
        readonly Navigation rail;
        public Item(Navigation rail,string route,string symbol,string zh,string en){
            this.rail=rail;Route=route;Symbol=symbol;Zh=zh;En=en;
            FlatStyle=FlatStyle.Flat;
            SetStyle(ControlStyles.UserPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);
            Click+=(s,e)=>rail.select(Route);
            TextAlign=ContentAlignment.MiddleLeft;
            UseMnemonic=false;
        }
        protected override void OnMouseEnter(EventArgs e){base.OnMouseEnter(e);Over=true;Invalidate();}
        protected override void OnMouseLeave(EventArgs e){base.OnMouseLeave(e);Over=Pressed=false;Invalidate();}
        protected override void OnMouseDown(MouseEventArgs e){base.OnMouseDown(e);Pressed=true;Invalidate();}
        protected override void OnMouseUp(MouseEventArgs e){base.OnMouseUp(e);Pressed=false;Invalidate();}
        protected override void OnPaint(PaintEventArgs e){
            var g=e.Graphics;
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.Clear(rail.BackColor);
            var bounds=new Rectangle(0,0,Width-1,Height-1);
            if(Chosen || Over || Pressed){
                var fill=Color.FromArgb(Pressed?30:Chosen&&Over?26:Chosen?19:13,rail.dark?Color.White:Color.Black);
                using(var brush=new SolidBrush(fill))
                using(var path=Rounded(bounds,rail.Unit(5)))g.FillPath(brush,path);
            }
            if(Chosen){
                using(var accent=new SolidBrush(rail.accent))
                using(var path=Rounded(new Rectangle(0,(Height-rail.Unit(17))/2,rail.Unit(3),rail.Unit(17)),rail.Unit(1)))
                    g.FillPath(accent,path);
            }
            Color color=Enabled?rail.ForeColor:SystemColors.GrayText;
            var flags=TextFormatFlags.NoPadding|TextFormatFlags.SingleLine|TextFormatFlags.VerticalCenter;
            int w=rail.Unit(40);
            TextRenderer.DrawText(g,Symbol,rail.icons,new Rectangle(0,0,w,Height),color,flags|TextFormatFlags.HorizontalCenter);
            if(Width>w+4)
                TextRenderer.DrawText(g,Text,rail.labels,new Rectangle(w+rail.Unit(3),0,Width-w-rail.Unit(6),Height),color,flags|TextFormatFlags.EndEllipsis);
            if(Focused && ShowFocusCues)ControlPaint.DrawFocusRectangle(g,Rectangle.Inflate(bounds,-2,-2),color,rail.BackColor);
        }
        static GraphicsPath Rounded(Rectangle r,int radius){
            var p=new GraphicsPath();
            int n=radius*2;
            p.AddArc(r.Left,r.Top,n,n,180,90);p.AddArc(r.Right-n,r.Top,n,n,270,90);
            p.AddArc(r.Right-n,r.Bottom-n,n,n,0,90);p.AddArc(r.Left,r.Bottom-n,n,n,90,90);
            p.CloseFigure();return p;
        }
    }
    readonly Item[] items;
    readonly ToolTip hints=new ToolTip{InitialDelay=400,ReshowDelay=100};
    readonly Action<string> select;
    bool dark,expanded,wide,zh;
    float scale=1;
    Color accent;
    Font icons,labels;
    int Unit(int size){return (int)Math.Round(size*scale);}
    public Navigation(Action<string> navigate){
        Dock=DockStyle.Left;
        AccessibleRole=AccessibleRole.ToolBar;
        select=route=>{
            if(route=="menu"){expanded=!expanded;Arrange();return;}
            navigate(route);
        };
        items=new[]{
            new Item(this,"menu","\uE700","导航菜单","Navigation"),
            new Item(this,"back","\uE72B","返回","Back"),
            new Item(this,"/","\uE9D9","普通监控","Single-hop"),
            new Item(this,"/chain","\uE71B","链式监控","Chains"),
            new Item(this,"/subscriptions","\uE8A5","订阅管理","Subscriptions"),
            new Item(this,"/chain-export","\uE898","发布订阅","Publish"),
            new Item(this,"/connectivity","\uE774","系统网络","Connectivity"),
            new Item(this,"/history","\uE81C","历史记录","History"),
            new Item(this,"/rules","\uE9D5","规则与模拟","Rules"),
            new Item(this,"/exclusions","\uF140","手动排除","Exclusions"),
            new Item(this,"browser","\uE8A7","在浏览器中打开","Open in browser"),
            new Item(this,"hub","\uE713","控制中心","Control center")
        };
        for(int i=0;i<items.Length;i++){items[i].TabIndex=i;Controls.Add(items[i]);}
        SetStyle(ControlStyles.OptimizedDoubleBuffer,true);
        Resize+=(s,e)=>Arrange();
    }
    public void Fit(int clientWidth,int dpi){
        scale=dpi/96f;
        bool next=clientWidth>=Unit(1008);
        if(wide!=next){wide=expanded=next;}
        if(icons==null || Math.Abs(icons.Size-Unit(16))>.01){
            if(icons!=null){icons.Dispose();labels.Dispose();}
            icons=new Font("Segoe Fluent Icons",Unit(16),GraphicsUnit.Pixel);
            if(icons.Name!="Segoe Fluent Icons"){icons.Dispose();icons=new Font("Segoe MDL2 Assets",Unit(16),GraphicsUnit.Pixel);}
            labels=new Font("Segoe UI",Unit(14),GraphicsUnit.Pixel);
        }
        Arrange();
    }
    public void Theme(bool isDark,bool chinese){
        dark=isDark;zh=chinese;
        BackColor=dark?Color.FromArgb(32,32,32):Color.FromArgb(243,243,243);
        ForeColor=dark?Color.FromArgb(246,246,246):Color.FromArgb(25,25,25);
        accent=dark?Color.FromArgb(96,205,255):Color.FromArgb(0,103,192);
        if(SystemInformation.HighContrast){BackColor=SystemColors.Window;ForeColor=SystemColors.WindowText;accent=SystemColors.Highlight;}
        foreach(var item in items){
            item.Text=item.AccessibleName=zh?item.Zh:item.En;
            hints.SetToolTip(item,item.Text);
        }
        AccessibleName=items[0].Text;Invalidate(true);
    }
    public void Mark(string page,bool canBack,bool online){
        foreach(var item in items){
            bool selected=item.Route==page;
            if(item.Chosen!=selected){item.Chosen=selected;item.Invalidate();}
            item.Enabled=item.Route=="back"?canBack:item.Route=="menu"||item.Route=="hub"||online;
        }
    }
    bool arranging;
    void Arrange(){
        if(arranging || items==null || Parent==null)return;
        arranging=true;
        try {
            Width=Unit(expanded?202:52);
            int gap=Unit(4),margin=Unit(6);
            int rows=items.Length-(expanded?1:0);
            int step=Math.Min(Unit(42),Math.Max(Unit(27),(Height-margin*2-gap*3)/rows));
            int y=margin;
            for(int i=0;i<items.Length;i++){
                int x=margin,w=Width-2*margin;
                if(expanded && i<2){w=Unit(40);if(i==1){x+=w+gap;y-=step;}}
                if(i==2 || i==6)y+=gap;
                if(i==items.Length-2)y=Math.Max(y,Height-2*step-margin);
                items[i].SetBounds(x,y,w,step-Unit(2));
                y+=step;
            }
        } finally {arranging=false;}
    }
    protected override void Dispose(bool disposing){
        if(disposing){hints.Dispose();if(icons!=null)icons.Dispose();if(labels!=null)labels.Dispose();}
        base.Dispose(disposing);
    }
}
