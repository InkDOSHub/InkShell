// x86-matrix: C++ dynamic: iostream, std::string, std::map, exceptions (unwinder), a virtual call.
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>
struct B { virtual ~B() {} virtual int f() const { return 1; } };
struct D : B { int f() const override { return 2; } };
int main() {
  std::map<std::string, int> m;
  for (int i = 0; i < 100; i++) m["k" + std::to_string(i % 10)] += i;
  int caught = 0;
  try { throw std::runtime_error("x"); } catch (const std::exception &e) { caught = e.what()[0] == 'x'; }
  const B &b = D();
  std::cout << "cpp keys=" << m.size() << " k3=" << m["k3"] << " caught=" << caught << " virt=" << b.f() << std::endl;
  return 0;
}
