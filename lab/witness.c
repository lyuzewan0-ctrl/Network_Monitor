// In-guest fixture for Linux / OpenWrt. Only loopback TCP is possible.
// Every receiving socket must match a live forwarding peer from the prior hop.
#include <arpa/inet.h>
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int peers[65536];
static pthread_mutex_t lock=PTHREAD_MUTEX_INITIALIZER;
struct connection {int fd, hop, from;};
static struct sockaddr_in local(int port) {
    return (struct sockaddr_in){.sin_family=AF_INET,.sin_port=htons(port),.sin_addr={htonl(INADDR_LOOPBACK)}};
}
static int relay(int input,int output) {
    char buf[16384];
    int n=read(input,buf,sizeof buf);
    if(n<=0)return 0;
    for(int sent=0;sent<n;){
        int count=write(output,buf+sent,n-sent);
        if(count<=0)return 0;
        sent+=count;
    }
    return 1;
}
static void *handle(void *arg) {
    struct connection c=*(struct connection*)arg;
    free(arg);
    int fd=c.fd,hop=c.hop,next=-1,port=0;
    char request[8192]={0},expect[100];
    for(int i=0;i<8191;i++){
        if(read(fd,request+i,1)!=1)goto finish;
        if(i>=3&&!memcmp(request+i-3,"\r\n\r\n",4))break;
    }
    if(hop==5){
        if(strncmp(request,"GET /lab.yaml ",14))goto finish;
        FILE *src=fopen("feed/lab.yaml","rb");
        if(!src)goto finish;
        fseek(src,0,SEEK_END);
        long size=ftell(src);
        rewind(src);
        dprintf(fd,"HTTP/1.1 200 OK\r\nContent-Length: %ld\r\nContent-Type: application/yaml\r\nConnection: close\r\n\r\n",size);
        for(size_t n;(n=fread(request,1,sizeof request,src));)if(write(fd,request,n)!=(ssize_t)n)break;
        fclose(src);
        puts("NM_DOWNLOAD");
        goto finish;
    }
    if(hop>=3&&(c.from<1||c.from>2)){puts("NM_BYPASS");goto finish;}
    if(hop==4){
        if(!strncmp(request,"GET /traffic ",13))printf("NM_TRAFFIC f%d/b1\n",c.from);
        dprintf(fd,"HTTP/1.1 204 No Content\r\nConnection: close\r\nX-Test-Route: f%d/b1\r\n\r\n",c.from);
        goto finish;
    }
    snprintf(expect,sizeof expect,"CONNECT 127.0.0.1:%d ",hop<=2?18903:18904);
    if(strncmp(request,expect,strlen(expect))){
        const char *portpart=strchr(request,':');
        int remote=portpart?atoi(portpart+1):0;
        if(hop==3&&(remote==443||remote==80)&&!strncmp(request,"CONNECT ",8))
            printf("NM_BLOCKED_EXTERNAL f%d/b1 port=%d\n",c.from,remote);
        else printf("NM_UNEXPECTED hop=%d port=%d\n",hop,remote);
        goto finish;
    }
    if(hop<=2&&!access(hop==1?"down1":"down2",F_OK)){
        printf("NM_REJECT f%d\n",hop);
        dprintf(fd,"HTTP/1.1 503 Unavailable\r\nConnection: close\r\n\r\n");
        goto finish;
    }
    struct sockaddr_in addr=local(0),target=local(hop<=2?18903:18904);
    socklen_t size=sizeof addr;
    next=socket(AF_INET,SOCK_STREAM,0);
    if(next<0||bind(next,(void*)&addr,size)||getsockname(next,(void*)&addr,&size))goto finish;
    port=ntohs(addr.sin_port);
    pthread_mutex_lock(&lock);
    peers[port]=hop<=2?hop:c.from;
    pthread_mutex_unlock(&lock);
    if(connect(next,(void*)&target,size))goto finish;
    dprintf(fd,"HTTP/1.1 200 Connection Established\r\n\r\n");
    struct pollfd fds[2]={{fd,POLLIN,0},{next,POLLIN,0}};
    while(poll(fds,2,8000)>0){
        if(fds[0].revents&&!relay(fd,next))break;
        if(fds[1].revents&&!relay(next,fd))break;
    }
finish:
    if(port){
        pthread_mutex_lock(&lock);
        peers[port]=0;
        pthread_mutex_unlock(&lock);
    }
    if(next>=0)close(next);
    close(fd);
    return NULL;
}
int main(void){
    signal(SIGPIPE,SIG_IGN);
    setbuf(stdout,NULL);
    struct pollfd fds[5];
    for(int i=0;i<5;i++){
        int s=socket(AF_INET,SOCK_STREAM,0),one=1;
        struct sockaddr_in addr=local(18901+i);
        setsockopt(s,SOL_SOCKET,SO_REUSEADDR,&one,sizeof one);
        if(bind(s,(void*)&addr,sizeof addr)||listen(s,16))return 1;
        fds[i]=(struct pollfd){s,POLLIN,0};
    }
    puts("NM_WITNESS_READY");
    while(poll(fds,5,-1)>0)for(int i=0;i<5;i++)if(fds[i].revents){
        struct sockaddr_in peer;
        socklen_t size=sizeof peer;
        int fd=accept(fds[i].fd,(void*)&peer,&size);
        if(fd<0)continue;
        struct connection *c=malloc(sizeof *c);
        pthread_mutex_lock(&lock);
        *c=(struct connection){fd,i+1,peers[ntohs(peer.sin_port)]};
        pthread_mutex_unlock(&lock);
        pthread_t t;
        if(pthread_create(&t,NULL,handle,c))return 2;
        pthread_detach(t);
    }
    return 1;
}
